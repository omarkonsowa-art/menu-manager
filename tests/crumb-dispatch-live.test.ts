import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { newId } from "@crumb/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { liveUpdatesFrom, type LiveMessage, type LiveUpdates } from "../apps/api/src/live";
import { ingestOrder, type OrderInput } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Crumb Dispatch live updates: the dispatch-live Worker as `wrangler deploy` bundles it, in workerd,
 * reached the way production reaches it (dashboard → API → DISPATCH_LIVE service binding), and the
 * API side that decides who may listen and what each branch hears.
 */
const COMPAT = "2026-07-01";

type Msg = LiveMessage & { seq?: number; at: string };

/** A WebSocket's messages, in order, with a wait for the next ones. */
function listen(ws: WebSocket) {
  const got: Msg[] = [];
  let wake: (() => void) | null = null;
  ws.addEventListener("message", (e) => {
    if (e.data === "pong") return;
    got.push(JSON.parse(e.data as string) as Msg);
    wake?.();
  });
  return {
    got,
    async take(n: number): Promise<Msg[]> {
      const deadline = Date.now() + 5000;
      while (got.length < n) {
        if (Date.now() > deadline) throw new Error(`Expected ${n} messages, got ${JSON.stringify(got)}`);
        await new Promise<void>((r) => {
          wake = r;
          setTimeout(r, 50);
        });
      }
      return got.splice(0, n);
    },
  };
}

describe("the dispatch-live Worker as deployed", () => {
  let mf: Miniflare;
  let outDir: string;

  beforeAll(async () => {
    outDir = mkdtempSync(join(tmpdir(), "dispatch-live-"));
    execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", outDir, "-c", "apps/dispatch-live/wrangler.toml", "--env", "production"], { stdio: "pipe" });
    const dashboard = await build({ entryPoints: ["apps/dashboard/worker.ts"], bundle: true, format: "esm", write: false });
    // Stands in for the API: the same liveUpdatesFrom the API Worker uses, without the database.
    const api = await build({
      stdin: {
        contents: `import { liveUpdatesFrom } from "./apps/api/src/live";
          export default { async fetch(req, env) {
            const live = liveUpdatesFrom(env.DISPATCH_LIVE);
            const url = new URL(req.url);
            const topic = url.searchParams.get("topic");
            if (req.method === "POST") { await live.publish(topic, await req.json()); return new Response("ok"); }
            if (req.headers.has("cookie")) return live.connect(topic, req);
            return new Response("no cookie", { status: 400 });
          } };`,
        resolveDir: process.cwd(),
        loader: "ts",
      },
      bundle: true,
      format: "esm",
      platform: "neutral",
      external: ["node:*"],
      write: false,
    });
    mf = new Miniflare({
      workers: [
        { name: "menu-dashboard", modules: true, script: dashboard.outputFiles[0]!.text, compatibilityDate: COMPAT, serviceBindings: { API: "menu-api", ASSETS: () => new Response("dashboard") } },
        { name: "menu-api", modules: true, script: api.outputFiles[0]!.text, compatibilityDate: COMPAT, compatibilityFlags: ["nodejs_compat"], serviceBindings: { DISPATCH_LIVE: "dispatch-live" } },
        {
          name: "dispatch-live",
          modules: true,
          scriptPath: join(outDir, "worker.js"),
          modulesRoot: outDir,
          compatibilityDate: COMPAT,
          compatibilityFlags: ["nodejs_compat"],
          durableObjects: { TOPICS: { className: "LiveTopic", useSQLite: true } },
        },
      ],
    });
    await mf.ready;
  }, 120_000);

  afterAll(async () => {
    await mf?.dispose();
    if (outDir) rmSync(outDir, { recursive: true, force: true });
  });

  const open = async (topic: string, since?: number) => {
    const res = await mf.dispatchFetch(`https://admin.test/api/live?topic=${topic}${since === undefined ? "" : `&since=${since}`}`, { headers: { upgrade: "websocket", cookie: "session=secret" } });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const l = listen(ws as unknown as WebSocket);
    ws.accept();
    return { ws, ...l };
  };
  const publish = (topic: string, messages: LiveMessage[]) => mf.dispatchFetch(`https://admin.test/api/live?topic=${topic}`, { method: "POST", body: JSON.stringify(messages) });

  it("passes WebSockets through the dashboard and the API, and pushes each message to every listener", async () => {
    const a = await open("branch:brn_one");
    const b = await open("branch:brn_one");
    const other = await open("branch:brn_two");
    expect((await a.take(1))[0]).toMatchObject({ type: "hello", seq: 0 });
    await b.take(1);
    await other.take(1);

    expect((await publish("branch:brn_one", [{ type: "changed", events: [] }, { type: "driver.location", ephemeral: true, driverId: "drv_1", lat: 31.2, lng: 29.9 }])).status).toBe(200);
    for (const l of [a, b]) {
      const [changed, gps] = await l.take(2);
      expect(changed).toMatchObject({ type: "changed", seq: 1 });
      expect(gps).toMatchObject({ type: "driver.location", lat: 31.2 });
      expect(gps!.seq).toBeUndefined();
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(other.got).toEqual([]);

    // Keep-alives are answered.
    const pong = new Promise((r) => a.ws.addEventListener("message", (e) => e.data === "pong" && r(true)));
    a.ws.send("ping");
    expect(await pong).toBe(true);
    for (const l of [a, b, other]) l.ws.close();
  });

  it("replays what a reconnecting socket missed, never GPS, and says reset once it is no longer kept", async () => {
    await publish("branch:brn_three", [{ type: "changed", n: 1 }, { type: "changed", n: 2 }, { type: "driver.location", ephemeral: true }, { type: "changed", n: 3 }]);
    const back = await open("branch:brn_three", 1);
    const [hello, ...missed] = await back.take(3);
    expect(hello).toMatchObject({ type: "hello", seq: 3 });
    expect(missed.map((m) => m.n)).toEqual([2, 3]);
    back.ws.close();

    // Further ahead than the topic (it forgot its messages) or not a number: reload.
    const ahead = await open("branch:brn_three", 99);
    expect((await ahead.take(2)).map((m) => m.type)).toEqual(["hello", "reset"]);
    ahead.ws.close();

    // More than the 200 kept since the socket's last message.
    const many = Array.from({ length: 100 }, (_, i) => ({ type: "changed", n: i }));
    for (let i = 0; i < 3; i++) await publish("branch:brn_four", many);
    const late = await open("branch:brn_four", 50);
    expect((await late.take(2)).map((m) => m.type)).toEqual(["hello", "reset"]);
    late.ws.close();
    const recent = await open("branch:brn_four", 250);
    const [, ...tail] = await recent.take(51);
    expect(tail.map((m) => m.seq)).toEqual(Array.from({ length: 50 }, (_, i) => 251 + i));
    recent.ws.close();
  });

  it("refuses unknown topics, bad publishes and plain requests, and has nothing else to serve", async () => {
    const live = await mf.getWorker("dispatch-live");
    expect((await live.fetch("https://live/topics/menu:x/connect", { headers: { upgrade: "websocket" } })).status).toBe(400);
    expect((await live.fetch("https://live/topics/branch:x/connect")).status).toBe(426);
    expect((await live.fetch("https://live/topics/branch:x/publish", { method: "POST", body: JSON.stringify({ messages: [] }) })).status).toBe(400);
    expect((await live.fetch("https://live/topics/branch:x/publish", { method: "POST", body: JSON.stringify({ messages: [{ nope: 1 }] }) })).status).toBe(400);
    expect((await live.fetch("https://live/")).status).toBe(404);
  });
});

describe("Dispatch live updates in the API", () => {
  const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
  const published: { topic: string; messages: LiveMessage[] }[] = [];
  const connected: { topic: string; headers: Headers }[] = [];
  const live: LiveUpdates = {
    publish: async (topic, messages) => void published.push({ topic, messages }),
    connect: async (topic, request) => {
      connected.push({ topic, headers: request.headers });
      return new Response("socket", { status: 200 });
    },
  };
  let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
  let api: ReturnType<typeof createApi>;
  let mailer: MemoryMailer;
  let accounts: Awaited<ReturnType<typeof seedAccounts>>;
  let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
  let dispatcher: ApiCall;
  let dispatcherToken: string;
  let branchMgrToken: string;

  beforeAll(async () => {
    dbHandle = await createLocalDb();
    mailer = new MemoryMailer();
    api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", live });
    accounts = await seedAccounts(api, dbHandle.db, mailer);
    seed = await seedSeekhMashwy(accounts.owner, xlsx);
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    const invite = async (email: string, roleKey: string) => {
      const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
      await accounts.owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roles.find((r) => r.starterKey === roleKey)!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
      return acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
    };
    dispatcherToken = await invite("dispatcher@local.test", "dispatcher");
    branchMgrToken = await invite("branch-manager@local.test", "branch_manager");
    dispatcher = client(api, dispatcherToken);
  });
  afterAll(() => dbHandle.close());

  const order = (externalRef: string): OrderInput => ({
    source: "foodics",
    externalRef,
    branchId: seed.branchA.id,
    channel: "delivery",
    state: "accepted",
    placedAt: "2026-10-23T19:00:00Z",
    subtotal: 20000,
    deliveryFee: 1500,
    total: 21500,
    paymentType: "cash",
    customer: { name: "Mona", phone: "0100 123 4567" },
    address: { text: "12 Syria St, Roushdy" },
    items: [{ name: "Filetto", quantity: 1, unitPrice: 20000 }],
  });
  const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);
  const socket = (branchId: string, token: string, upgrade = true) =>
    api.request(`/api/dispatch/branches/${branchId}/live?since=4`, { headers: { authorization: `Bearer ${token}`, cookie: "menu_session=abc", ...(upgrade ? { upgrade: "websocket", "sec-websocket-key": "k" } : {}) } });

  it("hands a branch's socket only to people who may view its dispatch", async () => {
    expect((await socket(seed.branchA.id, dispatcherToken)).status).toBe(200);
    expect(connected).toHaveLength(1);
    expect(connected[0]!.topic).toBe(`branch:${seed.branchA.id}`);
    expect((await socket(seed.branchA.id, dispatcherToken, false)).status).toBe(426);
    expect((await socket(seed.branchB.id, dispatcherToken)).status).toBe(403);
    expect((await socket(seed.branchA.id, branchMgrToken)).status).toBe(403);
    expect(connected).toHaveLength(1);
  });

  it("tells the branch after each change, with its events, and sends GPS without a reload", async () => {
    const staffId = newId("staff");
    await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Ahmed" });
    const { id: driverId } = await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id });
    published.length = 0;

    await dispatcher("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id });
    expect(published).toEqual([{ topic: `branch:${seed.branchA.id}`, messages: [{ type: "changed", branchId: seed.branchA.id, events: [] }] }]);

    published.length = 0;
    const t1 = new Date(Date.now() - 2000).toISOString();
    const t2 = new Date().toISOString();
    await dispatcher("POST", `/dispatch/drivers/${driverId}/locations`, { points: [{ lat: 31.21, lng: 29.91, recordedAt: t2 }, { lat: 31.2, lng: 29.9, recordedAt: t1 }, { lat: 300, lng: 0, recordedAt: t2 }] });
    expect(published).toEqual([{ topic: `branch:${seed.branchA.id}`, messages: [expect.objectContaining({ type: "driver.location", ephemeral: true, driverId, lat: 31.21, recordedAt: t2 })] }]);

    const { orderId } = await ingestOrder(dbHandle.db, accounts.orgId, order("L-1"), { kind: "integration", id: "foodics" });
    const task = (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId)))[0]!;
    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [task.id] });
    const run = await dispatcher<{ run: { version: number } }>("GET", `/dispatch/runs/${runId}`);
    published.length = 0;
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: run.run.version });
    // The driver's app hears it too, on their own topic.
    expect(published.map((p) => p.topic)).toEqual([`branch:${seed.branchA.id}`, `track:${task.id}`, `driver:${driverId}`]);
    expect(published[2]!.messages).toEqual([{ type: "changed" }]);
    const [changed] = published[0]!.messages;
    expect(changed).toMatchObject({ type: "changed", branchId: seed.branchA.id });
    expect((changed!.events as { type: string; entityId: string }[]).map((e) => [e.type, e.entityId])).toEqual([["DRIVER_ASSIGNED", orderId]]);
    // The customer's page hears only that something changed, never the events.
    expect(published[1]!.messages).toEqual([{ type: "changed" }]);

    // Once the order is on the way, the driver moving reloads the customer's map, without a replay.
    await dispatcher("POST", `/dispatch/tasks/${task.id}/kitchen`, { action: "MARK_READY", version: task.version + 1 });
    const fresh = (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, task.id)))[0]!;
    await dispatcher("POST", `/dispatch/tasks/${task.id}/actions`, { action: "PICK_UP", version: fresh.version });
    published.length = 0;
    await dispatcher("POST", `/dispatch/drivers/${driverId}/locations`, { points: [{ lat: 31.22, lng: 29.92, recordedAt: new Date().toISOString() }] });
    expect(published.find((p) => p.topic === `track:${task.id}`)?.messages).toEqual([{ type: "changed", ephemeral: true }]);
  });

  it("stays quiet about refused changes and reads", async () => {
    published.length = 0;
    expect(await status(dispatcher("POST", "/dispatch/runs/run_doesnotexist/actions", { action: "LOCK", version: 1 }))).toBe(404);
    expect(await status(dispatcher("POST", `/dispatch/drivers/drv_nope/shifts`, { branchId: seed.branchB.id }))).toBe(403);
    await dispatcher("GET", `/dispatch/branches/${seed.branchA.id}/tasks`);
    expect(published).toEqual([]);
  });

  it("passes on only the upgrade, never the session cookie or token", async () => {
    let sent: Request | null = null;
    const service = { fetch: async (input: string, init?: RequestInit) => ((sent = new Request(input, init)), new Response(null)) } as unknown as Fetcher;
    await liveUpdatesFrom(service).connect("branch:brn_x", new Request("https://admin.test/api/x?since=7&other=1", { headers: { upgrade: "websocket", "sec-websocket-key": "k", cookie: "menu_session=abc", authorization: "Bearer t" } }));
    expect(sent!.url).toBe("https://dispatch-live/topics/branch%3Abrn_x/connect?since=7");
    expect([...sent!.headers.keys()].sort()).toEqual(["sec-websocket-key", "upgrade"]);
  });

  it("answers 503 for sockets where live updates aren't set up", async () => {
    const plain = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
    const res = await plain.request(`/api/dispatch/branches/${seed.branchA.id}/live`, { headers: { authorization: `Bearer ${dispatcherToken}`, upgrade: "websocket" } });
    expect(res.status).toBe(503);
  });
});
