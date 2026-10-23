import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import type { Hono } from "hono";
import { connectPostgres, migratePostgres } from "@menu/db/postgres";
import { schema } from "@menu/db";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { bundleGuest } from "../scripts/local-env";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";

/**
 * The production setup end to end, without Cloudflare or Neon: the API Worker exactly as
 * `wrangler deploy` bundles it runs in workerd, talks to Postgres over a real socket through a
 * Hyperdrive binding, emails through Resend's HTTP API (caught here, nothing is sent), and
 * publishes into the KV and R2 the guest Worker reads. The dashboard Worker forwards /api/*.
 * The database is migrated with the same script the runbook uses against Neon.
 */
const ADMIN = "https://admin.test";
/** The local workerd lags production; behaviour the code relies on is older than both dates. */
const COMPAT = "2026-07-01";
let pglite: PGlite;
let socket: PGLiteSocketServer;
let mf: Miniflare;
let url: string;
let outDir: string;
const mailer = new MemoryMailer();

beforeAll(async () => {
  pglite = new PGlite();
  socket = new PGLiteSocketServer({ db: pglite, port: 0, host: "127.0.0.1", maxConnections: 20 });
  await socket.start();
  url = `postgres://postgres:postgres@${socket.getServerConn()}/postgres`;
  await migratePostgres(url);

  outDir = mkdtempSync(join(tmpdir(), "menu-api-"));
  execFileSync("npx", ["wrangler", "deploy", "--dry-run", "--outdir", outDir, "-c", "apps/api/wrangler.toml", "--env", "production"], { stdio: "pipe" });
  const dashboard = await build({ entryPoints: ["apps/dashboard/worker.ts"], bundle: true, format: "esm", write: false });

  const shared = { kvNamespaces: { MENU_KV: "menu-kv" }, r2Buckets: { SNAPSHOTS: "menu-snapshots" } };
  mf = new Miniflare({
    workers: [
      {
        name: "menu-dashboard",
        modules: true,
        script: dashboard.outputFiles[0]!.text,
        compatibilityDate: COMPAT,
        serviceBindings: { API: "menu-api", ASSETS: () => new Response("<!doctype html><title>dashboard</title>", { headers: { "content-type": "text/html" } }) },
      },
      {
        name: "menu-api",
        modules: true,
        scriptPath: join(outDir, "worker.js"),
        modulesRoot: outDir,
        compatibilityDate: COMPAT,
        compatibilityFlags: ["nodejs_compat"],
        hyperdrives: { HYPERDRIVE: url },
        ...shared,
        bindings: { APP_BASE_URL: ADMIN, GUEST_BASE_URL: "https://menu.test", EMAIL_FROM: "Menu <no-reply@menu.test>", RESEND_API_KEY: "re_test", INTERNAL_TOKEN: "cron-secret" },
        // Resend's API: record the message instead of sending it.
        outboundService: async (req: Request) => {
          if (new URL(req.url).host !== "api.resend.com") return new Response("blocked", { status: 599 });
          const m = (await req.json()) as { to: string[]; subject: string; text: string; html: string; tags: { value: string }[] };
          await mailer.send({ to: m.to[0]!, subject: m.subject, text: m.text, html: m.html, tag: m.tags[0]!.value });
          return Response.json({ id: "test" });
        },
      },
      { name: "menu-guest", modules: true, script: await bundleGuest(), compatibilityDate: COMPAT, ...shared },
    ],
  });
  await mf.ready;
}, 120_000);

afterAll(async () => {
  await mf?.dispose();
  await socket?.stop();
  await pglite?.close();
  if (outDir) rmSync(outDir, { recursive: true, force: true });
});

/** Just enough of Hono's `request` for the seed helpers, sent through the dashboard Worker. */
const viaDashboard = {
  request: async (path: string, init?: RequestInit) => {
    // Encode the body here (multipart uploads included) so Miniflare gets plain bytes and headers.
    const req = new Request(`${ADMIN}${path}`, init);
    const body = req.body ? await req.arrayBuffer() : undefined;
    const dashboard = await mf.getWorker("menu-dashboard");
    return (await dashboard.fetch(req.url, { method: req.method, headers: [...req.headers], body } as never)) as unknown as Response;
  },
} as unknown as Hono<any>;

let owner: Awaited<ReturnType<typeof seedAccounts>>["owner"];
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

describe("the Workers as deployed", () => {
  it("migrations apply to a real Postgres and re-running them changes nothing", async () => {
    await migratePostgres(url);
    const { db, close } = await connectPostgres(url);
    try {
      expect(await db.select().from(schema.users)).toEqual([]);
    } finally {
      await close();
    }
  });

  it("signs in, imports the spreadsheet, publishes, and the guest Worker serves the published menu", async () => {
    const { db, close } = await connectPostgres(url);
    try {
      const accounts = await seedAccounts(viaDashboard, db, mailer);
      owner = accounts.owner;
      seed = await seedSeekhMashwy(accounts.owner, "tests/seekh-mashwy-test-prices.xlsx");
    } finally {
      await close();
    }
    expect(mailer.sent.filter((m) => m.tag === "invite").map((m) => m.to)).toEqual(["owner1@local.test", "owner2@local.test"]);
    expect(seed.accepted.created).toBeGreaterThan(200);

    const guest = await mf.getWorker("menu-guest");
    const page = await guest.fetch(`https://menu.test/m/${seed.branchA.qrToken}?lang=en`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain('id="menu-meta"');
    expect(html).toContain("data-product-id");
  }, 120_000);

  it("the API Worker's cron publishes a scheduled release once it is due", async () => {
    const branchId = seed.branchA.id;
    const [dish] = (await owner<{ id: string; price: number | null; optionGroups: { kind: string }[] }[]>("GET", `/branches/${branchId}/products`)).filter(
      (p) => p.price != null && !p.optionGroups.some((g) => g.kind === "size"),
    );
    await owner("PUT", `/branches/${branchId}/products/${dish!.id}`, { priceOverride: 98700 });
    const at = new Date(Date.now() + 3_600_000);
    await owner("POST", `/branches/${branchId}/schedule-publish`, { at: at.toISOString() });
    const livePrice = async () => {
      const guest = await mf.getWorker("menu-guest");
      return (await guest.fetch(`https://menu.test/m/${seed.branchA.qrToken}?lang=en`)).text();
    };
    expect(await livePrice()).not.toContain("EGP 987<");

    const api = await mf.getWorker("menu-api");
    const kv = await mf.getKVNamespace("MENU_KV", "menu-api");
    expect(await kv.get("scheduled-releases:next")).toBeNull(); // scheduling forgot it
    await api.scheduled({ scheduledTime: new Date(at.getTime() - 60_000), cron: "* * * * *" });
    expect(await livePrice()).not.toContain("EGP 987<");
    // Remembered, so the minutes until then don't touch the database.
    expect(await kv.get("scheduled-releases:next")).toBe(at.toISOString());
    await api.scheduled({ scheduledTime: at, cron: "* * * * *" });
    expect(await livePrice()).toContain("EGP 987<");
    expect(await kv.get("scheduled-releases:next")).toBe("none");

    // The same run by hand needs the internal token.
    expect((await viaDashboard.request("/api/internal/scheduled-releases/run", { method: "POST" })).status).toBe(401);
    const run = await viaDashboard.request("/api/internal/scheduled-releases/run", { method: "POST", headers: { authorization: "Bearer cron-secret" } });
    expect(await run.json()).toEqual({ ran: 0, results: [], restocked: [], designs: [] });
  }, 60_000);

  it("the dashboard Worker serves the app for every other path", async () => {
    const dashboard = await mf.getWorker("menu-dashboard");
    const res = await dashboard.fetch(`${ADMIN}/team`);
    expect(await res.text()).toContain("<title>dashboard</title>");
    const me = await dashboard.fetch(`${ADMIN}/api/auth/me`);
    expect(me.status).toBe(401);
  });

  // Last: it deletes the seeded organization.
  it("the API Worker's daily cron purges an organization whose deletion is due, and the every-minute one doesn't", async () => {
    const { db, close } = await connectPostgres(url);
    try {
      await db.execute(sql`UPDATE core.organizations SET status = 'suspended', deletion_scheduled_for = now() - interval '1 minute'`);
      const api = await mf.getWorker("menu-api");
      await api.scheduled({ scheduledTime: new Date(), cron: "* * * * *" });
      expect((await db.select().from(schema.organizations))[0]!.status).toBe("suspended");
      await api.scheduled({ scheduledTime: new Date(), cron: "30 1 * * *" });
      const [org] = await db.select().from(schema.organizations);
      expect(org!.status).toBe("deleted");
      expect(org!.purgedScope!.branchIds).toContain(seed.branchA.id);
    } finally {
      await close();
    }
    const guest = await mf.getWorker("menu-guest");
    expect((await guest.fetch(`https://menu.test/m/${seed.branchA.qrToken}?lang=en`)).status).toBe(404);
  }, 60_000);

  it("the bundled API fits the Workers free-plan size limit (3 MB compressed)", () => {
    expect(gzipSync(readFileSync(join(outDir, "worker.js"))).length).toBeLessThan(3 * 1024 * 1024);
  });
});
