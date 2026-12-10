import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { newId } from "@crumb/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { pushConfigFromEnv, pushSender, signApnsJwt, type ExpoMessage, type LiveActivityPayload, type PushSender } from "../apps/api/src/customer-push";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { ingestOrder } from "../apps/api/src/orders";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Guest app pushes: a phone following an order hears each new status once, by push or Live Activity. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dispatcher: ApiCall;
let driverId: string;

const expoSent: ExpoMessage[] = [];
const liveSent: { token: string; payload: LiveActivityPayload }[] = [];
let goneTokens = new Set<string>();
const sender: PushSender = {
  async expo(messages) {
    expoSent.push(...messages);
    return messages.map((m) => (goneTokens.has(m.to) ? { status: "error" as const, details: { error: "DeviceNotRegistered" } } : { status: "ok" as const }));
  },
  async liveActivity(token, payload) {
    liveSent.push({ token, payload });
    return goneTokens.has(token) ? "gone" : "ok";
  },
};

const IOS = "ExponentPushToken[iosPhoneAAAAAAAAAAAA]";
const ANDROID = "ExponentPushToken[androidPhoneBBBBBBBB]";
const ACTIVITY = "a1b2c3d4".repeat(8);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local", trackBaseUrl: "http://track.local", push: sender });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
  const roles = await accounts.owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  await accounts.owner("POST", "/team/members", { email: "dispatcher@local.test", name: "dispatcher", grants: [{ roleId: roles.find((r) => r.starterKey === "dispatcher")!.id, scopeType: "branch", scopeId: seed.branchA.id }] });
  dispatcher = client(api, await acceptInvite(api, tokenFromEmail(mailer, "dispatcher@local.test", "invite"), LOCAL_PASSWORD));
  const staffId = newId("staff");
  await dbHandle.db.insert(schema.coreStaff).values({ id: staffId, organizationId: accounts.orgId, name: "Ahmed Mahmoud", phone: "01001234567" });
  driverId = (await accounts.owner<{ id: string }>("POST", "/dispatch/drivers", { staffId, homeBranchId: seed.branchA.id, capacityUnits: 3 })).id;
  await dispatcher("POST", `/dispatch/drivers/${driverId}/shifts`, { branchId: seed.branchA.id });
});
afterAll(() => dbHandle.close());

async function newTask(ref: string) {
  const { orderId } = await ingestOrder(
    dbHandle.db,
    accounts.orgId,
    {
      source: "foodics",
      externalRef: ref,
      branchId: seed.branchA.id,
      channel: "delivery",
      state: "accepted",
      placedAt: new Date().toISOString(),
      subtotal: 20000,
      deliveryFee: 1500,
      total: 21500,
      paymentType: "cash",
      customer: { name: "Mona", phone: "0100 765 4321" },
      address: { text: "12 Syria St", lat: 31.2567, lng: 29.9711 },
      items: [{ name: "Filetto", quantity: 1, unitPrice: 20000 }],
    },
    { kind: "integration", id: "foodics" },
  );
  const [task] = await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.orderId, orderId));
  const { url } = await dispatcher<{ url: string }>("POST", `/dispatch/tasks/${task!.id}/tracking-links`);
  return { task: task!, token: new URL(url).pathname.split("/").pop()! };
}
const versionOf = async (taskId: string) => (await dbHandle.db.select().from(schema.dispatchDeliveryTasks).where(eq(schema.dispatchDeliveryTasks.id, taskId)))[0]!.version;
const register = (token: string, body: unknown) => api.request(`/api/track/${token}/push`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("Customer pushes", () => {
  it("registers a phone with only the tracking link, and refuses junk", async () => {
    const { token } = await newTask("PUSH-1");
    expect((await register(token, { kind: "expo", platform: "ios", token: IOS, lang: "en" })).status).toBe(201);
    // Again is fine (the app registers on every open).
    expect((await register(token, { kind: "expo", platform: "ios", token: IOS, lang: "en" })).status).toBe(201);
    expect((await register(token, { kind: "expo", platform: "ios", token: "not-a-token" })).status).toBe(400);
    expect((await register(token, { kind: "live_activity", platform: "android", token: ACTIVITY })).status).toBe(400);
    expect((await register("x".repeat(30), { kind: "expo", platform: "ios", token: IOS })).status).toBe(404);
  });

  it("sends each new status once: Live Activity on iOS, live notification data on Android", async () => {
    const { task, token } = await newTask("PUSH-2");
    await register(token, { kind: "expo", platform: "ios", token: IOS, lang: "en" });
    await register(token, { kind: "live_activity", platform: "ios", token: ACTIVITY, lang: "en" });
    await register(token, { kind: "expo", platform: "android", token: ANDROID, lang: "ar" });
    expoSent.length = 0;
    liveSent.length = 0;

    await dispatcher("POST", `/dispatch/tasks/${task.id}/kitchen`, { action: "START_PREPARATION", version: await versionOf(task.id) });
    // The iPhone has a Live Activity, so it moves there without a banner on top.
    expect(liveSent).toHaveLength(1);
    expect(liveSent[0]!.payload.aps.event).toBe("update");
    expect(liveSent[0]!.payload.aps.alert).toBeUndefined();
    expect(JSON.parse(liveSent[0]!.payload.aps["content-state"].props)).toMatchObject({ status: "preparing", title: "In the kitchen", step: 1 });
    expect(expoSent.map((m) => m.to)).toEqual([ANDROID]);
    expect(expoSent[0]).toMatchObject({ priority: "high", data: { kind: "order", title: "في المطبخ", loud: false, live: { status: "preparing", rtl: true } } });
    expect(expoSent[0]!.title).toBeUndefined();

    // A change that doesn't move the customer's status sends nothing.
    expoSent.length = 0;
    liveSent.length = 0;
    await dispatcher("POST", `/dispatch/tasks/${task.id}/predicted-ready`, { at: new Date(Date.now() + 15 * 60_000).toISOString(), version: await versionOf(task.id) });
    expect(liveSent).toHaveLength(0);
    expect(expoSent).toHaveLength(0);

    const { id: runId } = await dispatcher<{ id: string }>("POST", "/dispatch/runs", { driverId, taskIds: [task.id] });
    const run = await dispatcher<{ run: { version: number } }>("GET", `/dispatch/runs/${runId}`);
    await dispatcher("POST", `/dispatch/runs/${runId}/actions`, { action: "LOCK", version: run.run.version });
    await dispatcher("POST", `/dispatch/tasks/${task.id}/kitchen`, { action: "MARK_READY", version: await versionOf(task.id) });
    liveSent.length = 0;
    await dispatcher("POST", `/dispatch/tasks/${task.id}/actions`, { action: "PICK_UP", version: await versionOf(task.id) });
    const onTheWay = liveSent.at(-1)!.payload.aps;
    expect(JSON.parse(onTheWay["content-state"].props)).toMatchObject({ driver: "Ahmed" });
    // Leaving the branch is worth a sound.
    expect(onTheWay.alert?.title).toMatch(/On the way|Almost there/);

    liveSent.length = 0;
    expoSent.length = 0;
    await dispatcher("POST", `/dispatch/tasks/${task.id}/actions`, { action: "COMPLETE_DELIVERY", version: await versionOf(task.id) });
    expect(liveSent[0]!.payload.aps).toMatchObject({ event: "end", alert: { title: "Delivered. Enjoy!" } });
    expect(liveSent[0]!.payload.aps["dismissal-date"]).toBeGreaterThan(liveSent[0]!.payload.aps.timestamp);
    // At the end the iPhone also gets its banner, and Android hears it's loud.
    expect(expoSent.find((m) => m.to === IOS)).toMatchObject({ title: "Delivered. Enjoy!", sound: "default", data: { url: expect.stringMatching(/^mabroom:\/\/order\//) } });
    expect(expoSent.find((m) => m.to === ANDROID)?.data).toMatchObject({ loud: true, live: { status: "delivered" } });
  });

  it("stops sending to a phone the push service says is gone", async () => {
    const { task, token } = await newTask("PUSH-3");
    const dead = "ExponentPushToken[deadPhoneCCCCCCCCCCC]";
    await register(token, { kind: "expo", platform: "ios", token: dead });
    goneTokens = new Set([dead]);
    await dispatcher("POST", `/dispatch/tasks/${task.id}/kitchen`, { action: "START_PREPARATION", version: await versionOf(task.id) });
    const [row] = await dbHandle.db.select().from(schema.dispatchCustomerPush).where(eq(schema.dispatchCustomerPush.token, dead));
    expect(row!.disabledAt).not.toBeNull();
    goneTokens = new Set();
  });

  it("signs APNs provider tokens and reaches Expo and APNs with the right headers", async () => {
    const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
    const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----`;
    const jwt = await signApnsJwt("TEAM123456", "KEY1234567", pem, 1_700_000_000_000);
    const [h, c, s] = jwt.split(".");
    expect(JSON.parse(atob(h!.replace(/-/g, "+").replace(/_/g, "/")))).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(JSON.parse(atob(c!.replace(/-/g, "+").replace(/_/g, "/")))).toEqual({ iss: "TEAM123456", iat: 1_700_000_000 });
    const sig = Uint8Array.from(atob(s!.replace(/-/g, "+").replace(/_/g, "/") + "==".slice(0, (4 - (s!.length % 4)) % 4)), (x) => x.charCodeAt(0));
    expect(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, sig, new TextEncoder().encode(`${h}.${c}`))).toBe(true);

    const calls: { url: string; init: RequestInit }[] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return url.includes("exp.host") ? Response.json({ data: [{ status: "ok" }] }) : new Response(null, { status: 200 });
    }) as unknown as typeof fetch;
    const real = pushSender(pushConfigFromEnv({ APNS_TEAM_ID: "TEAM123456", APNS_KEY_ID: "KEY1234567", APNS_PRIVATE_KEY: pem, APNS_ENV: "sandbox" }), fake);
    expect(await real.expo([{ to: IOS, data: {} }])).toEqual([{ status: "ok" }]);
    expect(await real.liveActivity!(ACTIVITY, { aps: { timestamp: 1, event: "update", "content-state": { name: "OrderActivity", props: "{}" } } })).toBe("ok");
    const apns = calls.find((x) => x.url.includes("apple"))!;
    expect(apns.url).toBe(`https://api.sandbox.push.apple.com/3/device/${ACTIVITY}`);
    expect(apns.init.headers).toMatchObject({ "apns-push-type": "liveactivity", "apns-topic": "com.mabroom.guest.push-type.liveactivity" });
    expect(pushConfigFromEnv({}).apns).toBeUndefined();
  });
});
