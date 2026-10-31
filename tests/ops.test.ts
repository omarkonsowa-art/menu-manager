import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { sql } from "drizzle-orm";
import { createLocalDb } from "@menu/db/local";
import { uuidv7, type AnalyticsEvent } from "@menu/analytics";
import { dayRange, ensureAnalyticsSchema, ingest, localDay, rollupDay } from "@menu/analytics-server";
import { checkMenus, type UptimeTarget } from "@menu/ops";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { runUptimeCheck } from "../apps/api/src/uptime";
import { startGuest } from "../scripts/local-env";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";

/**
 * Running cost and reliability (PRD 15, 17, 20): the uptime checker against the real guest worker,
 * availability and publish health per branch, and cost per branch, per 1,000 visits and per AI job.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const OPS_TOKEN = "test-ops";

let guest: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const today = localDay(Date.now());

const call = async (path: string, init: { method?: string; token?: string | null; body?: unknown } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json" };
  const token = init.token === undefined ? accounts.adminToken : init.token;
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await api.request(`/api${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

beforeAll(async () => {
  guest = await startGuest();
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: guest.url, mailer, appBaseUrl: "http://app.local", opsToken: OPS_TOKEN });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
});

afterAll(async () => {
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

describe("uptime checks", () => {
  it("the checker loads every live branch through its QR link and the console shows availability", async () => {
    const targets = await call("/ops/uptime/targets", { token: OPS_TOKEN });
    expect(targets.status).toBe(200);
    expect((targets.body as unknown as UptimeTarget[]).map((t) => t.branchId).sort()).toEqual([seed.branchA.id, seed.branchB.id].sort());

    const results = await checkMenus(targets.body as unknown as UptimeTarget[]);
    expect(results.every((r) => r.ok && r.status === 200 && r.servedPublicationId === r.livePublicationId)).toBe(true);
    // A broken QR link (or a menu that stopped answering) is down, with the reason.
    const [broken] = await checkMenus([{ branchId: seed.branchB.id, url: `${guest.url}/m/no-such-token`, livePublicationId: null }]);
    expect(broken).toMatchObject({ ok: false, status: 404, error: "HTTP 404" });
    const [unreachable] = await checkMenus([{ branchId: seed.branchB.id, url: "http://127.0.0.1:9/m/x", livePublicationId: null }]);
    expect(unreachable).toMatchObject({ ok: false, status: 0 });

    // Results from the last half hour: branch A up every minute, branch B down for 3 of 30 minutes.
    // The report is per Cairo month, so in a month's first half hour the checks end just before it
    // starts and the previous month is read instead (deploys at 00:05 on 1 November failed).
    const monthStart = dayRange(`${localDay(Date.now()).slice(0, 7)}-01`).start;
    const now = Date.now() - monthStart < 31 * 60_000 ? monthStart : Date.now();
    const month = localDay(now - 60_000).slice(0, 7);
    const stored = [];
    for (let i = 30; i >= 1; i--) {
      const at = new Date(now - i * 60_000).toISOString();
      stored.push({ ...results.find((r) => r.branchId === seed.branchA.id)!, checkedAt: at });
      stored.push(i <= 3 ? { ...broken!, checkedAt: at } : { ...results.find((r) => r.branchId === seed.branchB.id)!, checkedAt: at });
    }
    expect((await call("/ops/uptime", { method: "POST", token: OPS_TOKEN, body: { checker: "test", results: stored } })).body).toEqual({ stored: 60 });

    const rel = await call(`/platform/ops/reliability?month=${month}`);
    expect(rel.status).toBe(200);
    const a = rel.body.branches.find((b: { branchId: string }) => b.branchId === seed.branchA.id);
    const b = rel.body.branches.find((b: { branchId: string }) => b.branchId === seed.branchB.id);
    expect(a.availability).toMatchObject({ checks: 30, failures: 0, downMinutes: 0, availability: 1, staleChecks: 0 });
    expect(b.availability).toMatchObject({ checks: 30, failures: 3, lastFailure: { status: 404 } });
    expect(b.availability.downMinutes).toBeGreaterThanOrEqual(2);
    // Half an hour of checks can't prove a monthly target either way.
    expect(a.availability.meetsTarget).toBeNull();
    // The seed published each branch once, this month.
    const current = await call(`/platform/ops/reliability?month=${localDay(Date.now()).slice(0, 7)}`);
    expect(current.body.branches.find((x: { branchId: string }) => x.branchId === seed.branchA.id)).toMatchObject({ live: true, publishes: 1 });
  });

  it("the checker needs its token, and the endpoints don't exist without one configured", async () => {
    expect((await call("/ops/uptime/targets", { token: "wrong" })).status).toBe(401);
    const noOps = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: guest.url, mailer: new MemoryMailer(), appBaseUrl: "http://app.local" });
    expect((await noOps.request("/api/ops/uptime/targets", { headers: { authorization: `Bearer ${OPS_TOKEN}` } })).status).toBe(404);
  });
});

describe("uptime check from the API timer", () => {
  it("checks every live menu, and emails the super admins once when a menu is down and once when it is back", async () => {
    const targets = (await call("/ops/uptime/targets", { token: OPS_TOKEN })).body as unknown as UptimeTarget[];
    const b = targets.find((t) => t.branchId === seed.branchB.id)!;
    let bDown = false;
    const fetchVia: typeof fetch = (input, init) => (bDown && String(input) === b.url ? Promise.reject(new Error("connection refused")) : fetch(input, init));
    const mailer = new MemoryMailer();
    const run = () => runUptimeCheck(dbHandle.db, { guestBaseUrl: guest.url, appBaseUrl: "http://app.local", mailer, fetch: fetchVia });
    const alerts = () => mailer.sent.filter((m) => m.tag.startsWith("uptime-")).map((m) => m.tag);

    // The checks stored by the tests above end with failures for branch B, so this first run is its recovery.
    expect(await run()).toMatchObject({ checked: 2, down: [] });
    mailer.sent.length = 0;
    bDown = true;
    expect((await run()).down).toEqual([seed.branchB.id]);
    expect(alerts()).toEqual([]); // one failed check is not an outage yet
    await run();
    expect(alerts()).toEqual(["uptime-down"]);
    expect(mailer.sent.at(-1)!.subject).toMatch(/^Menu down: /);
    await run();
    expect(alerts()).toEqual(["uptime-down"]); // still down: no repeat
    bDown = false;
    await run();
    expect(alerts()).toEqual(["uptime-down", "uptime-up"]);
    await run();
    expect(alerts()).toEqual(["uptime-down", "uptime-up"]);
    const stored = (await dbHandle.db.execute(sql`SELECT count(*)::int n FROM ops_uptime_check WHERE checker = 'api-timer'`)) as unknown as { rows?: { n: number }[] } | { n: number }[];
    expect((Array.isArray(stored) ? stored : stored.rows!)[0]!.n).toBe(12);
  });
});

describe("running cost", () => {
  it("only the super admin sees costs and can change the price list", async () => {
    expect((await call("/platform/ops/costs", { token: accounts.owners[0]!.token })).status).toBe(403);
    expect((await call("/platform/ops/prices", { method: "PUT", body: { perVisit: { kvReads: -1 } } })).status).toBe(400);
    const put = await call("/platform/ops/prices", { method: "PUT", body: { fixedMonthlyMicroUsd: { "Workers plan": 5_000_000, Postgres: 25_000_000 } } });
    expect(put.status).toBe(200);
    expect((await call("/platform/ops/prices")).body.prices.fixedMonthlyMicroUsd).toEqual({ "Workers plan": 5_000_000, Postgres: 25_000_000 });
    const [entry] = ((await dbHandle.db.execute(sql`SELECT action FROM core.audit_log WHERE entity = 'ops_prices'`)) as unknown as { rows: { action: string }[] }).rows;
    expect(entry?.action).toBe("update");
  });

  it("estimates cost per branch and per 1,000 visits from recorded usage, and lists AI jobs once they are costed", async () => {
    // 30 visits at branch A and 10 at branch B today.
    await ensureAnalyticsSchema(dbHandle.db);
    const events: AnalyticsEvent[] = [];
    const t = Date.now() - 60_000;
    for (const [branchId, n] of [[seed.branchA.id, 30], [seed.branchB.id, 10]] as const) {
      for (let i = 0; i < n; i++) {
        events.push({ event_id: uuidv7(), name: "menu_open", schema_version: 1, rule_version: 1, occurred_at: t, page_instance_id: `p${i}`, session_id: `${branchId}-${i}`, visitor_id: `v${i}`, storage_mode: "persistent", publication_id: "pub", branch_id: branchId, brand_id: seed.brandId, qr_id: null, locale: "ar" });
      }
    }
    await ingest(dbHandle.db, { batch: { sent_at: Date.now(), events: events.slice(0, 20) }, received_at: Date.now() });
    await ingest(dbHandle.db, { batch: { sent_at: Date.now(), events: events.slice(20) }, received_at: Date.now() });
    await rollupDay(dbHandle.db, today);

    const before = await call(`/platform/ops/costs?from=${today}&to=${today}`);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ visits: 40, visitsMeasured: true, aiCostRecorded: true, aiJobs: { count: 0, costMicroUsd: 0 }, days: 1 });
    const a = before.body.branches.find((b: { branchId: string }) => b.branchId === seed.branchA.id);
    const b = before.body.branches.find((b: { branchId: string }) => b.branchId === seed.branchB.id);
    // One day of the fixed $30 a month, shared 3:1 by visits.
    expect(a.cost.fixedShare).toBe(750_000);
    expect(b.cost.fixedShare).toBe(250_000);
    expect(a.per1000Visits).toBe(25_000_000);
    expect(a).toMatchObject({ name: "Test Branch A", brandName: "Seekh Mashwy", visits: 30, publishes: 1 });

    // AI import jobs with a cost count against their brand.
    await dbHandle.db.execute(sql`UPDATE import_jobs SET ai_model = 'test-model', ai_cost_micro_usd = 400000`);
    const after = await call(`/platform/ops/costs?from=${today}&to=${today}`);
    expect(after.body).toMatchObject({ aiCostRecorded: true, aiJobs: { count: 1, costMicroUsd: 400_000 } });
    expect(after.body.branches.find((x: { branchId: string }) => x.branchId === seed.branchA.id).cost.ai).toBe(300_000);
  });

  it("with analytics off, counts menus served from Cloudflare and shows Neon's own figures", async () => {
    const asked: { url: string; body: string; auth: string | null }[] = [];
    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      asked.push({ url, body: String(init?.body ?? ""), auth: new Headers(init?.headers).get("authorization") });
      if (url.includes("analytics_engine/sql")) return Response.json({ data: [{ branch_id: seed.branchA.id, n: "120" }, { branch_id: seed.branchB.id, n: 40 }] });
      return Response.json({ project: { compute_time_seconds: 36_000, active_time_seconds: 144_000, synthetic_storage_size: 2e9, consumption_period_start: "2026-10-01T00:00:00Z", consumption_period_end: "2026-11-01T00:00:00Z" } });
    }) as typeof fetch;
    const withUsage = createApi({
      db: dbHandle.db,
      store: guest.store,
      guestBaseUrl: guest.url,
      mailer: new MemoryMailer(),
      appBaseUrl: "http://app.local",
      usage: { cloudflare: { accountId: "acc", token: "cf-token", dataset: "menus_served" }, neon: { apiKey: "neon-key", projectId: "proj" }, fetch: fakeFetch },
    });
    // A week before any analytics was recorded.
    const day = localDay(Date.now() - 10 * 86_400_000);
    const res = await withUsage.request(`/api/platform/ops/costs?from=${day}&to=${day}`, { headers: { authorization: `Bearer ${accounts.adminToken}` } });
    const body = (await res.json()) as Record<string, any>;
    expect(body).toMatchObject({ visitsSource: "served", visitsMeasured: true, visits: 160, sources: { cloudflare: true, neon: true } });
    expect(asked[0]!.url).toBe("https://api.cloudflare.com/client/v4/accounts/acc/analytics_engine/sql");
    expect(asked[0]!.body).toMatch(/FROM menus_served WHERE timestamp >= toDateTime\('\d{4}-\d\d-\d\d \d\d:\d\d:\d\d'\)/);
    expect(asked[0]!.auth).toBe("Bearer cf-token");
    expect(body.database).toMatchObject({ plan: "Free", totalMicroUsd: 0, measured: false });
    expect(body.database.storageGb).toBeGreaterThan(0);
    // 10 compute-hours and 2 GB, on the Free plan: no bill, 10% of the 100-hour allowance.
    expect(body.neon).toMatchObject({ computeHours: 10, activeHours: 40, storageGb: 2, error: null, bill: { plan: "Free", totalMicroUsd: 0, freeComputeUsed: 0.1 } });
  });

  it("projects the monthly cost of 1.5 million visits a year", async () => {
    const cap = await call("/platform/ops/capacity");
    expect(cap.body.scenarios.map((s: { adoption: number; visitsPerDay: number }) => [s.adoption, s.visitsPerDay])).toEqual([
      [0.25, 1027],
      [0.5, 2055],
      [1, 4110],
    ]);
    expect(cap.body.scenarios[2].monthVisits).toBe(125_000);
    // Analytics off: the $30 of plans set above and nothing else, usage stays inside the allowances and the
    // database on the Free plan; on: the database awake most of the day on Launch.
    expect(cap.body.scenarios[2].monthCostMicroUsd).toBe(30_000_000);
    expect(cap.body.scenarios[2].analyticsOn.monthCostMicroUsd).toBeGreaterThan(20_000_000);
    expect(cap.body.scenarios[2].analyticsOn.databaseAwakeHours).toBeGreaterThan(540);
  });
});
