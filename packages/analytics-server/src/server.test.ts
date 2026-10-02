import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createLocalDb } from "@menu/db/local";
import { uuidv7, type AnalyticsEvent } from "@menu/analytics";
import { ensureAnalyticsSchema, ingest, purgeOldIps, rollupDay, queries, localDay, analyticsInternalRoutes, analyticsReadRoutes } from "./index";
import { rowsOf } from "./schema";

let h: Awaited<ReturnType<typeof createLocalDb>>;
const NOW = Date.parse("2026-10-05T10:00:00Z");
const DAY = localDay(NOW);

function ev(over: Partial<AnalyticsEvent> = {}): AnalyticsEvent {
  return {
    event_id: uuidv7(),
    name: "menu_open",
    schema_version: 1,
    rule_version: 1,
    occurred_at: NOW,
    page_instance_id: "pg1",
    session_id: "s1",
    visitor_id: "v1",
    storage_mode: "persistent",
    publication_id: "pub1",
    branch_id: "b1",
    brand_id: "seekh",
    qr_id: null,
    locale: "en",
    ...over,
  };
}
const send = (events: AnalyticsEvent[], over: { sent_at?: number; received_at?: number; ip?: string } = {}) =>
  ingest(h.db, { batch: { sent_at: over.sent_at ?? NOW, events }, received_at: over.received_at ?? NOW, ip: over.ip });
const count = async (table: string) => rowsOf<{ n: number }>(await h.db.execute(sql.raw(`SELECT count(*)::int n FROM ${table}`)))[0]!.n;

beforeAll(async () => {
  h = await createLocalDb();
  await ensureAnalyticsSchema(h.db);
  await ensureAnalyticsSchema(h.db); // idempotent
});
afterAll(() => h.close());
beforeEach(async () => {
  await h.db.execute(sql`TRUNCATE analytics_event, analytics_quarantine, analytics_ip, analytics_daily_branch, analytics_daily_dish, analytics_daily_search`);
});

describe("ingest", () => {
  it("stores each event once however often it is resent", async () => {
    const batch = [ev(), ev({ name: "item_impression", product_id: "p1", occurred_at: NOW + 1000 })];
    expect(await send(batch)).toEqual({ stored: 2, quarantined: 0 });
    expect(await send(batch, { received_at: NOW + 3000, sent_at: NOW + 3000 })).toEqual({ stored: 0, quarantined: 0 });
    expect(await count("analytics_event")).toBe(2);
  });

  it("quarantines bad events with the reason and keeps the good ones", async () => {
    const r = await send([
      ev(),
      ev({ event_id: "not-a-uuid" }),
      ev({ name: "order_placed" as AnalyticsEvent["name"] }),
      ev({ branch_id: "b1'; DROP TABLE x" }),
      ev({ occurred_at: NOW - 3 * 86_400_000 }),
    ]);
    expect(r).toEqual({ stored: 1, quarantined: 4 });
    const reasons = rowsOf<{ reason: string }>(await h.db.execute(sql`SELECT reason FROM analytics_quarantine ORDER BY id`)).map((x) => x.reason);
    expect(reasons).toEqual(["bad_event_id", "unknown_name", "bad_branch_id", "out_of_range_time"]);
  });

  it("corrects a phone clock that is hours off using the batch's sent time", async () => {
    const offset = -5 * 3_600_000;
    await send([ev({ occurred_at: NOW + offset - 2000 })], { sent_at: NOW + offset, received_at: NOW });
    const [row] = rowsOf<{ t: string }>(await h.db.execute(sql`SELECT occurred_at t FROM analytics_event`));
    expect(new Date(row!.t).getTime()).toBe(NOW - 2000);
  });

  it("keeps IP addresses only in the restricted table, and only for 30 days", async () => {
    await send([ev()], { ip: "203.0.113.9" });
    const [row] = rowsOf<{ event: string }>(await h.db.execute(sql`SELECT event::text event FROM analytics_event`));
    expect(row!.event).not.toContain("203.0.113.9");
    expect(await count("analytics_ip")).toBe(1);
    await purgeOldIps(h.db, NOW + 31 * 86_400_000);
    expect(await count("analytics_ip")).toBe(0);
  });
});

describe("rollups and read queries", () => {
  /** Three sessions on b1, one on b2 (other brand); "kofta" searched by two sessions, "pizza" by one. */
  async function seed() {
    let t = NOW;
    const at = () => (t += 2000);
    const session = (s: string, v: string | null, branch = "b1", brand = "seekh", extra: Partial<AnalyticsEvent>[] = []) =>
      [ev({ session_id: s, visitor_id: v, branch_id: branch, brand_id: brand, occurred_at: at() }), ...extra.map((x) => ev({ session_id: s, visitor_id: v, branch_id: branch, brand_id: brand, occurred_at: at(), ...x }))];
    await send([
      ...session("s1", "v1", "b1", "seekh", [
        { name: "item_impression", product_id: "p1" },
        { name: "item_open", product_id: "p1", placement_id: "c1:p1", open_id: "o1" },
        { name: "search_query", episode_id: "e1", query_norm: "kofta", result_count: 0, reason: "no_match" },
        { name: "active_time", active_ms: 12_000 },
      ]),
      ...session("s2", "v1", "b1", "seekh", [
        { name: "search_query", episode_id: "e2", query_norm: "kofta", result_count: 0, reason: "no_match" },
        { name: "active_time", active_ms: 4_000 },
      ]),
      ...session("s3", null, "b1", "seekh", [{ name: "search_query", episode_id: "e3", query_norm: "pizza", result_count: 0, reason: "no_match" }]),
      ...session("s4", "v9", "b2", "mabroom", [{ name: "list_add", product_id: "p7", quantity_delta: 1 }]),
      ev({ session_id: "staff", internal: true, occurred_at: at() }),
    ]);
    await rollupDay(h.db, DAY);
  }
  const range = { from: DAY, to: DAY };

  it("a branch summary counts sessions, uniques and searches by the rules", async () => {
    await seed();
    const s = await queries.summary(h.db, { branchId: "b1" }, range);
    expect(s.sessions).toBe(3);
    expect(s.uniqueBrowsers).toMatchObject({ count: 1, sessionsWithoutBrowserId: 1 });
    expect(s.dishViews).toBe(1);
    expect(s.engagedSessions).toBe(3);
    expect(s.medianEngagedSeconds).toBe(8);
    expect(s.searches).toMatchObject({ total: 3, failedNotOnMenu: 3, failedRate: null });
    expect(s.excluded.staffEvents).toBe(1);
  });

  it("failed-search text needs two sessions, the rest is grouped as other", async () => {
    await seed();
    const r = await queries.searches(h.db, { branchId: "b1" }, range);
    expect(r.queries.map((q) => q.query)).toEqual(["kofta"]);
    expect(r.other).toMatchObject({ searches: 1, sessions: 1, failedNotOnMenu: 1 });
  });

  it("brand and platform scopes add up branches without double-counting browsers", async () => {
    await seed();
    expect((await queries.summary(h.db, { brandId: "mabroom" }, range)).sessions).toBe(1);
    const all = await queries.summary(h.db, { all: true }, range);
    expect(all.sessions).toBe(4);
    expect(all.uniqueBrowsers.count).toBe(2);
    expect(all.orderListSessions).toBe(1);
    const per = await queries.branches(h.db, { all: true }, range);
    expect(per.map((b) => [b.branchId, b.sessions])).toEqual([["b1", 3], ["b2", 1]]);
  });

  it("rebuilding a day replaces its rows instead of adding to them", async () => {
    await seed();
    await rollupDay(h.db, DAY);
    expect((await queries.summary(h.db, { branchId: "b1" }, range)).sessions).toBe(3);
  });
});

describe("routes", () => {
  it("internal routes need the token, read routes ask authorize", async () => {
    const internal = analyticsInternalRoutes(h.db, "secret");
    const body = JSON.stringify([{ batch: { sent_at: Date.now(), events: [ev({ occurred_at: Date.now() })] }, received_at: Date.now() }]);
    expect((await internal.request("/ingest", { method: "POST", body })).status).toBe(401);
    expect((await internal.request("/ingest", { method: "POST", body, headers: { authorization: "Bearer secret" } })).status).toBe(200);
    const read = analyticsReadRoutes(h.db, (_req, scope) => "branchId" in scope && scope.branchId === "b1");
    expect((await read.request("/branches/b1/summary")).status).toBe(200);
    expect((await read.request("/branches/b2/summary")).status).toBe(404);
    expect((await read.request("/platform/summary")).status).toBe(404);
    expect((await read.request("/branches/b1/summary?from=yesterday")).status).toBe(400);
  });
});
