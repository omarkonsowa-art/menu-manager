import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createLocalDb } from "@menu/db/local";
import { uuidv7, type AnalyticsEvent } from "@menu/analytics";
import { ensureAnalyticsSchema, ingest, purgeOldIps, rollupDay, queries, localDay, analyticsInternalRoutes, analyticsReadRoutes, applyRetention, retentionCutoff, runRollup, purgeDeletedOrganizations } from "./index";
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
  await h.db.execute(sql`TRUNCATE analytics_event, analytics_quarantine, analytics_ip, analytics_daily_branch, analytics_daily_dish, analytics_daily_search, analytics_daily_promotion, analytics_daily_breakdown, analytics_rollup_run`);
});

describe("ingest", () => {
  it("stores each event once however often it is resent", async () => {
    const batch = [ev(), ev({ name: "item_impression", product_id: "p1", occurred_at: NOW + 1000 })];
    expect(await send(batch)).toEqual({ stored: 2, quarantined: 0 });
    expect(await send(batch, { received_at: NOW + 3000, sent_at: NOW + 3000 })).toEqual({ stored: 0, quarantined: 0 });
    expect(await count("analytics_event")).toBe(2);
    const twice = ev();
    expect(await send([twice, twice])).toEqual({ stored: 1, quarantined: 0 });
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

describe("comparisons, distributions and insights", () => {
  const HOUR = 3_600_000;
  const YESTERDAY = localDay(NOW - 86_400_000);
  /** `n` sessions at one instant on b1, each opening `product`; extra events per session optional. */
  async function visits(prefix: string, n: number, at: number, product = "p1", extra: (i: number) => Partial<AnalyticsEvent>[] = () => [], device?: "phone" | "desktop") {
    const events: AnalyticsEvent[] = [];
    for (let i = 0; i < n; i++) {
      const base = { session_id: `${prefix}${i}`, visitor_id: `${prefix}v${i}`, occurred_at: at };
      events.push(ev(base), ev({ ...base, name: "item_open", product_id: product, placement_id: `c:${product}`, open_id: `${prefix}o${i}` }));
      for (const x of extra(i)) events.push(ev({ ...base, ...x }));
    }
    for (let i = 0; i < events.length; i += 100) {
      await ingest(h.db, { batch: { sent_at: at, events: events.slice(i, i + 100) }, received_at: at, device_class: device });
    }
  }

  it("compares a running day with the same elapsed time of the day before", async () => {
    await visits("early", 3, NOW - 86_400_000 - HOUR);
    await visits("late", 4, NOW - 86_400_000 + HOUR); // after this time of day yesterday: not comparable yet
    await visits("today", 5, NOW - HOUR);
    await rollupDay(h.db, YESTERDAY);
    await rollupDay(h.db, DAY);
    const running = await queries.summary(h.db, { branchId: "b1" }, { from: DAY, to: DAY }, { now: NOW });
    expect(running.comparison.range).toEqual({ from: YESTERDAY, to: YESTERDAY });
    expect(running.comparison.endsAt).toBe(new Date(NOW - 86_400_000).toISOString());
    expect(running.comparison.sessions).toEqual({ current: 5, previous: 3, change: 2, changePct: null });
    expect(running.comparison.uniqueBrowsers).toMatchObject({ current: 5, previous: 3 });
    // A finished day compares with the whole day before.
    const done = await queries.summary(h.db, { branchId: "b1" }, { from: DAY, to: DAY }, { now: NOW + 2 * 86_400_000 });
    expect(done.comparison.endsAt).toBeNull();
    expect(done.comparison.sessions.previous).toBe(7);
    // An explicit period (this month vs last month) is used as given.
    const month = await queries.summary(h.db, { branchId: "b1" }, { from: DAY, to: DAY }, { now: NOW, compare: { from: "2026-09-01", to: "2026-09-05" } });
    expect(month.comparison.range).toEqual({ from: "2026-09-01", to: "2026-09-05" });
    expect(month.comparison.sessions.previous).toBe(0);
  });

  it("shows a percentage change only on a large enough earlier figure", () => {
    expect(queries.change(12, 0)).toEqual({ current: 12, previous: 0, change: 12, changePct: null });
    expect(queries.change(12, queries.MIN_CHANGE_BASE - 1).changePct).toBeNull();
    expect(queries.change(45, 30)).toMatchObject({ change: 15, changePct: 50 });
    expect(queries.change(27, 30).changePct).toBe(-10);
  });

  it("splits visits by local hour, weekday, language and device, and records when figures were updated", async () => {
    await visits("ph", 2, NOW, "p1", () => [], "phone");
    await visits("ar", 1, NOW + HOUR, "p1", () => [], "desktop");
    await h.db.execute(sql`UPDATE analytics_event SET event = jsonb_set(event, '{locale}', '"ar-EG"') WHERE session_id = 'ar0'`);
    await send([ev({ session_id: "staff", internal: true })]);
    expect((await queries.summary(h.db, { branchId: "b1" }, { from: DAY, to: DAY })).updatedAt).toBeNull();
    const before = Date.now();
    await rollupDay(h.db, DAY);
    const d = await queries.distribution(h.db, { branchId: "b1" }, { from: DAY, to: DAY });
    expect(d.timezone).toBe("Africa/Cairo");
    const hour = (t: number) => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", hourCycle: "h23", hour: "2-digit" }).format(t));
    expect(d.byHour[hour(NOW)]!.sessions).toBe(2);
    expect(d.byHour[hour(NOW + HOUR)]!.sessions).toBe(1);
    expect(d.byHour.reduce((a, b) => a + b.sessions, 0)).toBe(3);
    expect(d.byWeekday.find((w) => w.sessions > 0)).toEqual({ weekday: 1, days: 1, sessions: 3 }); // 5 October 2026 is a Monday
    expect(d.languages).toEqual([{ value: "en", sessions: 2 }, { value: "ar", sessions: 1 }]);
    expect(d.devices).toEqual([{ value: "phone", sessions: 2 }, { value: "desktop", sessions: 1 }]);
    const s = await queries.summary(h.db, { branchId: "b1" }, { from: DAY, to: DAY });
    expect(Date.parse(s.updatedAt!)).toBeGreaterThanOrEqual(before - 1000);
  });

  it("insights: rising dishes only on 100+ views each period, failed searches, promotions and Order list", async () => {
    await visits("prev", 100, NOW - 86_400_000 - HOUR, "p1");
    await visits("prevfew", 20, NOW - 86_400_000 - HOUR, "p2");
    await visits("cur", 130, NOW - HOUR, "p1", (i) => [
      ...(i < 40 ? [{ name: "promotion_impression" as const, promotion_id: "lunch" }] : []),
      ...(i < 10 ? [{ name: "promotion_click" as const, promotion_id: "lunch" }] : []),
      ...(i < 3 ? [{ name: "search_query" as const, episode_id: `ep${i}`, query_norm: "sushi", result_count: 0, reason: "no_match" as const }] : []),
      ...(i < 6 ? [{ name: "list_add" as const, product_id: "p1", quantity_delta: 1 }] : []),
    ]);
    await visits("curfew", 60, NOW - HOUR, "p2"); // tripled, but under 100 views in each period
    await rollupDay(h.db, YESTERDAY);
    await rollupDay(h.db, DAY);
    const r = await queries.insights(h.db, { branchId: "b1" }, { from: DAY, to: DAY }, { now: NOW });
    expect(r.items.map((i) => i.kind)).toEqual(["rising_dish", "zero_result_search", "promotion_engagement", "order_list"]);
    expect(r.items[0]).toEqual({ kind: "rising_dish", productId: "p1", views: 130, previousViews: 100, changePct: 30 });
    expect(r.items[1]).toMatchObject({ query: "sushi", failedSearches: 3, sessions: 3, notOnMenu: 3 });
    expect(r.items[2]).toMatchObject({ promotionId: "lunch", exposedSessions: 40, engagedSessions: 10, engagementRate: 25 });
    expect(r.items[3]).toMatchObject({ sessions: 6, visits: 190, previousSessions: 0, changePct: null, topProductId: "p1", topProductAdds: 6 });
    expect(JSON.stringify(r)).not.toMatch(/revenue|sales|purchase/i);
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
    expect((await read.request("/branches/b1/insights?cmpFrom=2026-09-01&cmpTo=2026-09-07")).status).toBe(200);
    expect((await read.request("/branches/b1/summary?cmpFrom=2026-09-01")).status).toBe(400);
    expect((await read.request("/branches/b1/distribution")).status).toBe(200);
    expect((await read.request("/branches/b2/insights")).status).toBe(404);
  });
});

describe("retention", () => {
  const partitions = async () =>
    rowsOf<{ name: string }>(await h.db.execute(sql`SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid ORDER BY 1`)).map((r) => r.name);

  it("keeps raw events 24 calendar months, counted in Cairo days", () => {
    expect(retentionCutoff(NOW)).toBe("2024-10-05");
    expect(retentionCutoff(Date.parse("2026-01-31T23:30:00Z"))).toBe("2024-02-01"); // already Feb 1 in Cairo
    expect(retentionCutoff(Date.parse("2028-02-29T10:00:00Z"))).toBe("2026-02-28");
  });

  it("deletes old raw events and quarantine rows only for rolled-up days, and keeps the rollups", async () => {
    const OLD = Date.parse("2024-09-15T10:00:00Z"); // rolled up
    const UNROLLED = Date.parse("2024-08-10T10:00:00Z"); // never rolled up
    const at = (t: number) => ({ sent_at: t, received_at: t });
    const quarantineAt = (t: number) => h.db.execute(sql`UPDATE analytics_quarantine SET received_at = ${new Date(t).toISOString()} WHERE received_at > now() - interval '1 hour'`);
    await send([ev({ occurred_at: OLD }), ev({ occurred_at: OLD, session_id: "s2", visitor_id: "v2" }), ev({ event_id: "bad" })], at(OLD));
    await quarantineAt(OLD);
    await send([ev({ occurred_at: UNROLLED }), ev({ event_id: "bad" })], at(UNROLLED));
    await quarantineAt(UNROLLED);
    await send([ev()]);
    await rollupDay(h.db, "2024-09-15");
    await rollupDay(h.db, DAY);
    expect(await partitions()).toEqual(expect.arrayContaining(["analytics_event_2024_08", "analytics_event_2024_09", "analytics_event_2026_10"]));

    expect(await applyRetention(h.db, NOW)).toEqual({ events: 2, quarantine: 1, partitionsDropped: 1 });
    expect(await count("analytics_event")).toBe(2); // the unrolled old day and today
    expect(await count("analytics_quarantine")).toBe(1);
    expect(await partitions()).not.toContain("analytics_event_2024_09");
    // The de-identified daily figures stay.
    expect((await queries.summary(h.db, { branchId: "b1" }, { from: "2024-09-15", to: "2024-09-15" })).sessions).toBe(2);

    // Once the late day is rolled up, the next run takes it too; a second run finds nothing.
    await rollupDay(h.db, "2024-08-10");
    expect(await applyRetention(h.db, NOW)).toEqual({ events: 1, quarantine: 1, partitionsDropped: 1 });
    expect(await applyRetention(h.db, NOW)).toEqual({ events: 0, quarantine: 0, partitionsDropped: 0 });
    expect(await count("analytics_event")).toBe(1);
    // A dropped month is created again if an event for it ever arrives.
    expect(await send([ev({ occurred_at: OLD })], at(OLD))).toEqual({ stored: 1, quarantined: 0 });
  });

  it("the scheduled rollup applies retention, and an old day cannot be rebuilt from what is left", async () => {
    await send([ev({ occurred_at: Date.parse("2024-09-15T10:00:00Z") })], { sent_at: Date.parse("2024-09-15T10:00:00Z"), received_at: Date.parse("2024-09-15T10:00:00Z") });
    await rollupDay(h.db, "2024-09-15");
    await send([ev()]);
    const r = await runRollup(h.db, { now: NOW });
    expect(r.days).toEqual([localDay(NOW - 86_400_000), DAY]);
    expect(r.retention.events).toBe(1);
    expect(await count("analytics_event")).toBe(1);
    const internal = analyticsInternalRoutes(h.db, "secret");
    const post = (day: string) => internal.request("/rollup", { method: "POST", body: JSON.stringify({ day }), headers: { authorization: "Bearer secret" } });
    expect((await post("2020-01-01")).status).toBe(400);
    expect((await post(localDay(Date.now()))).status).toBe(200);
  });
});

describe("deleted organizations", () => {
  it("removes their raw events, IPs, quarantined payloads and search terms once, and keeps everyone else's", async () => {
    await send([ev()], { ip: "203.0.113.8" });
    await send([ev({ branch_id: "b2", brand_id: "latino", visitor_id: "v2", session_id: "s2" })], { ip: "203.0.113.9" });
    await send([ev({ branch_id: "b2", brand_id: "latino" })].map((e) => ({ ...e, name: "nope" }) as unknown as AnalyticsEvent));
    await rollupDay(h.db, DAY);
    await h.db.execute(sql`INSERT INTO analytics_daily_search VALUES (${DAY}, 'b1', 'kofta', 1, 1, 0, 0), (${DAY}, 'b2', 'tacos', 1, 1, 0, 0)`);
    expect(await count("analytics_quarantine")).toBe(1);
    // The tombstone org-deletion.ts leaves: Latino (brand latino, branch b2) is gone.
    await h.db.execute(sql`INSERT INTO core.organizations (id, name, status, purged_at, purged_scope)
      VALUES ('org-latino', 'Latino', 'deleted', now(), ${JSON.stringify({ brandIds: ["latino"], branchIds: ["b2"] })}::jsonb)`);

    const [done] = await purgeDeletedOrganizations(h.db);
    expect(done).toEqual({ organizationId: "org-latino", events: 1, ips: 1, quarantine: 1, searches: 1 });
    const left = rowsOf<{ branch_id: string }>(await h.db.execute(sql`SELECT branch_id FROM analytics_event`)).map((r) => r.branch_id);
    expect(left).toEqual(["b1"]);
    expect(rowsOf<{ branch_id: string }>(await h.db.execute(sql`SELECT branch_id FROM analytics_ip`)).map((r) => r.branch_id)).toEqual(["b1"]);
    expect(rowsOf<{ query_norm: string }>(await h.db.execute(sql`SELECT query_norm FROM analytics_daily_search`)).map((r) => r.query_norm)).toEqual(["kofta"]);
    // Counts by id stay (PRD section 16): the daily branch rollup for b2 is kept.
    expect(rowsOf<{ n: number }>(await h.db.execute(sql`SELECT count(*)::int n FROM analytics_daily_branch WHERE branch_id = 'b2'`))[0]!.n).toBe(1);

    // Done once: the next run (the cron's rollup) finds nothing to do.
    expect(await purgeDeletedOrganizations(h.db)).toEqual([]);
    expect((await runRollup(h.db, { now: NOW })).deletedOrganizations).toEqual([]);
  });
});
