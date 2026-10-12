import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@menu/db";
import { computeMetrics, RULES_V1 } from "@menu/analytics";
import { rowsOf } from "./schema";
import { loadDayEvents } from "./rollup";
import { dayRange, localDay, REPORTING_TZ } from "./time";

/** Who the numbers are for: one branch, one brand, or every restaurant (super admin). */
export type Scope = { branchId: string } | { brandId: string } | { all: true };

export interface Range {
  from: string;
  to: string;
}

/** Percentages on fewer than this many observations are hidden (spec: dashboard wording rules). */
export const MIN_BASE = 30;
/** Failed-search text shows only once this many sessions searched it (Omar, 2 October 2026). */
export const MIN_QUERY_SESSIONS = 2;

/** A change is shown as a percentage only when the earlier figure is at least this; otherwise as plain numbers. */
export const MIN_CHANGE_BASE = 30;
/** Insight trends (rising dish interest, Order list change) need this many observations in each period (PRD section 14). */
export const MIN_TREND_OBSERVATIONS = 100;
/** A dish counts as rising when its views grew by at least this many percent. */
export const RISING_PCT = 20;

/** Options for views that compare with an earlier period. */
export interface CompareOptions {
  /** The period to compare with; default the same number of days immediately before. */
  compare?: Range;
  /** Clock for "today", injectable for tests. */
  now?: number;
}

const rate = (n: number, base: number) => (base >= MIN_BASE ? Math.round((n / base) * 1000) / 10 : null);

/** Filter on a daily table's branch_id for a scope. */
function scopeFilter(scope: Scope, table: string): SQL {
  if ("branchId" in scope) return sql`${sql.raw(table)}.branch_id = ${scope.branchId}`;
  if ("brandId" in scope) return sql`${sql.raw(table)}.branch_id IN (SELECT DISTINCT branch_id FROM analytics_daily_branch WHERE brand_id = ${scope.brandId})`;
  return sql`true`;
}

/** Filter on raw events for a scope and local-day range. */
function rawFilter(scope: Scope, range: Range, endAt?: number): SQL {
  const start = new Date(dayRange(range.from).start).toISOString();
  const end = new Date(endAt ?? dayRange(range.to).end).toISOString();
  const s =
    "branchId" in scope ? sql`branch_id = ${scope.branchId}` : "brandId" in scope ? sql`brand_id = ${scope.brandId}` : sql`true`;
  return sql`${s} AND NOT internal AND occurred_on BETWEEN ${range.from}::date - 1 AND ${range.to}::date + 1 AND occurred_at >= ${start} AND occurred_at < ${end}`;
}

const num = (v: unknown) => Number(v ?? 0);

const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const lengthDays = (r: Range) => Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000) + 1;

/**
 * The period to compare a range with: the given one, or the same number of days immediately before.
 * When the range ends today, today is still running, so the earlier period stops at the same time of
 * day on its last day (equal elapsed time) instead of counting that whole day.
 */
export function comparisonOf(range: Range, opts: CompareOptions = {}): { range: Range; endsAt: number | null } {
  const n = lengthDays(range);
  const prev = opts.compare ?? { from: shiftDay(range.from, -n), to: shiftDay(range.from, -1) };
  const now = opts.now ?? Date.now();
  if (range.to !== localDay(now)) return { range: prev, endsAt: null };
  const elapsed = now - dayRange(range.to).start;
  const last = dayRange(prev.to);
  return { range: prev, endsAt: Math.min(last.start + elapsed, last.end) };
}

/** A figure next to its value in the earlier period. The percentage is left out on a small or zero base. */
export function change(current: number, previous: number) {
  return {
    current,
    previous,
    change: current - previous,
    changePct: previous >= MIN_CHANGE_BASE ? Math.round(((current - previous) / previous) * 1000) / 10 : null,
  };
}

interface PeriodFigures {
  sessions: number;
  uniqueBrowsers: number;
  dishViews: number;
  engagedSessions: number;
  searches: number;
  failedSearches: number;
  orderListSessions: number;
  dishViewsByProduct: Record<string, number>;
}

/**
 * Headline figures and dish views for a period. With `endAt`, the last day counts only events before
 * that instant, computed from raw events with the rollup's own rules; the other days come from rollups.
 */
async function periodFigures(db: Db, scope: Scope, range: Range, endAt: number | null): Promise<PeriodFigures> {
  const fullTo = endAt == null ? range.to : shiftDay(range.to, -1);
  const out: PeriodFigures = { sessions: 0, uniqueBrowsers: 0, dishViews: 0, engagedSessions: 0, searches: 0, failedSearches: 0, orderListSessions: 0, dishViewsByProduct: {} };
  if (range.from <= fullTo) {
    const [t = {}] = rowsOf<Record<string, unknown>>(
      await db.execute(sql`
        SELECT sum(sessions) sessions, sum(dish_views) dish_views, sum(engaged_sessions) engaged_sessions, sum(searches) searches,
          sum(failed_no_match) + sum(failed_unavailable) failed, sum(list_add_sessions) list_add_sessions
        FROM analytics_daily_branch d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${fullTo}`),
    );
    out.sessions = num(t.sessions);
    out.dishViews = num(t.dish_views);
    out.engagedSessions = num(t.engaged_sessions);
    out.searches = num(t.searches);
    out.failedSearches = num(t.failed);
    out.orderListSessions = num(t.list_add_sessions);
    const dishRows = rowsOf<{ product_id: string; views: number }>(
      await db.execute(sql`
        SELECT product_id, sum(views)::int views FROM analytics_daily_dish d
        WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${fullTo} GROUP BY product_id`),
    );
    for (const r of dishRows) out.dishViewsByProduct[r.product_id] = num(r.views);
  }
  if (endAt != null) {
    const lastDay = { from: range.to, to: range.to };
    const branchIds = rowsOf<{ branch_id: string }>(
      await db.execute(sql`SELECT DISTINCT branch_id FROM analytics_event WHERE ${rawFilter(scope, lastDay, endAt)}`),
    ).map((r) => r.branch_id);
    for (const branchId of branchIds) {
      const m = computeMetrics((await loadDayEvents(db, branchId, range.to)).filter((e) => e.occurred_at < endAt));
      out.sessions += m.sessions;
      out.dishViews += m.dishViews;
      out.engagedSessions += m.engagedSessions;
      out.searches += m.search.searches;
      out.failedSearches += m.search.failedNoMatch + m.search.failedUnavailable;
      out.orderListSessions += m.listAddSessions;
      for (const [p, v] of Object.entries(m.dishViewsByProduct)) out.dishViewsByProduct[p] = (out.dishViewsByProduct[p] ?? 0) + v;
    }
  }
  const [u = {}] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`SELECT count(DISTINCT visitor_id) n FROM analytics_event WHERE ${rawFilter(scope, range, endAt ?? undefined)}`),
  );
  out.uniqueBrowsers = num(u.n);
  return out;
}

/** When the rollup job last finished, for the "Figures updated at" line. */
export async function lastRollup(db: Db): Promise<string | null> {
  const [r] = rowsOf<{ finished_at: unknown }>(await db.execute(sql`SELECT finished_at FROM analytics_rollup_run WHERE id = 1`));
  return r?.finished_at ? new Date(String(r.finished_at)).toISOString() : null;
}

export async function summary(db: Db, scope: Scope, range: Range, opts: CompareOptions = {}) {
  const where = scopeFilter(scope, "d");
  const [t = {}] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT sum(sessions) sessions, sum(sessions_without_browser_id) no_id, sum(dish_views) dish_views, sum(dish_seen) dish_seen,
        sum(quick_closes) quick_closes, sum(category_views) category_views, sum(engaged_sessions) engaged_sessions,
        sum(searches) searches, sum(search_successful) search_successful, sum(search_no_pick) search_no_pick,
        sum(failed_no_match) failed_no_match, sum(failed_unavailable) failed_unavailable, sum(list_add_sessions) list_add_sessions,
        sum(internal_excluded) internal_excluded, sum(suspect_sessions) suspect_sessions, sum(quarantined) quarantined,
        max(built_at) built_at
      FROM analytics_daily_branch d WHERE ${where} AND day BETWEEN ${range.from} AND ${range.to}`),
  );
  const raw = rawFilter(scope, range);
  // Uniques are counted over the whole range from raw events, never summed from daily figures.
  const [u = {}] = rowsOf<Record<string, unknown>>(await db.execute(sql`SELECT count(DISTINCT visitor_id) n FROM analytics_event WHERE ${raw}`));
  const [med = {}] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY ms) median FROM (
        SELECT session_id, sum((event->>'active_ms')::bigint) ms FROM analytics_event
        WHERE ${raw} AND name = 'active_time' AND (event->>'active_ms')::bigint <= ${RULES_V1.maxDeltaMs}
        GROUP BY session_id) s`),
  );
  const sessions = num(t.sessions);
  const searches = num(t.searches);
  const failed = num(t.failed_no_match) + num(t.failed_unavailable);
  const cmp = comparisonOf(range, opts);
  const prev = await periodFigures(db, scope, cmp.range, cmp.endsAt);
  return {
    scope,
    range,
    timezone: REPORTING_TZ,
    ruleVersion: RULES_V1.version,
    /** When the rollups for this range were last rebuilt. */
    builtAt: t.built_at ? new Date(String(t.built_at)).toISOString() : null,
    /** When the rollup job last finished; show it as the data-freshness time. */
    updatedAt: await lastRollup(db),
    /** Headline figures against the earlier period; `endsAt` is set when that period was cut to equal elapsed time. */
    comparison: {
      range: cmp.range,
      endsAt: cmp.endsAt == null ? null : new Date(cmp.endsAt).toISOString(),
      sessions: change(sessions, prev.sessions),
      uniqueBrowsers: change(num(u.n), prev.uniqueBrowsers),
      dishViews: change(num(t.dish_views), prev.dishViews),
      engagedSessions: change(num(t.engaged_sessions), prev.engagedSessions),
      searches: change(searches, prev.searches),
      failedSearches: change(failed, prev.failedSearches),
      orderListSessions: change(num(t.list_add_sessions), prev.orderListSessions),
    },
    sessions,
    uniqueBrowsers: {
      count: num(u.n),
      sessionsWithoutBrowserId: num(t.no_id),
      note: "Distinct measured browsers, not people: one guest on two phones counts twice, a shared phone once.",
    },
    dishViews: num(t.dish_views),
    dishSeen: num(t.dish_seen),
    viewRate: rate(num(t.dish_views), num(t.dish_seen)),
    quickCloses: num(t.quick_closes),
    categoryViews: num(t.category_views),
    engagedSessions: num(t.engaged_sessions),
    engagedRate: rate(num(t.engaged_sessions), sessions),
    medianEngagedSeconds: med.median == null ? null : Math.round(num(med.median) / 1000),
    searches: {
      total: searches,
      successful: num(t.search_successful),
      noPick: num(t.search_no_pick),
      failedNotOnMenu: num(t.failed_no_match),
      failedNotAvailableNow: num(t.failed_unavailable),
      failedRate: rate(failed, searches),
    },
    orderListSessions: num(t.list_add_sessions),
    excluded: { staffEvents: num(t.internal_excluded), suspectSessions: num(t.suspect_sessions), quarantinedEvents: num(t.quarantined) },
  };
}

export async function branches(db: Db, scope: Scope, range: Range) {
  return rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT branch_id, brand_id, sum(sessions)::int sessions, sum(dish_views)::int dish_views, sum(dish_seen)::int dish_seen,
        sum(engaged_sessions)::int engaged_sessions, sum(searches)::int searches,
        (sum(failed_no_match) + sum(failed_unavailable))::int failed_searches, sum(list_add_sessions)::int order_list_sessions
      FROM analytics_daily_branch d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
      GROUP BY branch_id, brand_id ORDER BY sessions DESC`),
  ).map((r) => ({
    branchId: String(r.branch_id),
    brandId: String(r.brand_id),
    sessions: num(r.sessions),
    dishViews: num(r.dish_views),
    // Rates per session, so a busy branch doesn't look better just for being busy.
    viewRate: rate(num(r.dish_views), num(r.dish_seen)),
    engagedRate: rate(num(r.engaged_sessions), num(r.sessions)),
    failedSearchRate: rate(num(r.failed_searches), num(r.searches)),
    orderListSessions: num(r.order_list_sessions),
  }));
}

export async function dishes(db: Db, scope: Scope, range: Range, limit = 50) {
  return rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT product_id, sum(views)::int views, sum(seen)::int seen, sum(list_adds)::int list_adds
      FROM analytics_daily_dish d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
      GROUP BY product_id ORDER BY views DESC, seen DESC LIMIT ${limit}`),
  ).map((r) => ({
    productId: String(r.product_id),
    views: num(r.views),
    seen: num(r.seen),
    viewRate: rate(num(r.views), num(r.seen)),
    orderListAdds: num(r.list_adds),
  }));
}

/**
 * How guests use the Order list (طلبي): visits that added a dish, opened the list, added and then
 * checked it, took a dish off, and dishes added per visit that added any. In visits, never orders.
 */
export async function orderList(db: Db, scope: Scope, range: Range) {
  const [t = {}] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT sum(add_sessions)::int add_sessions, sum(open_sessions)::int open_sessions,
        sum(add_then_open_sessions)::int add_then_open, sum(remove_sessions)::int remove_sessions, sum(dishes_added)::int dishes_added
      FROM analytics_daily_order_list d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}`),
  );
  const [v = {}] = rowsOf<Record<string, unknown>>(
    await db.execute(sql`SELECT sum(sessions)::int sessions FROM analytics_daily_branch d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}`),
  );
  const sessions = num(v.sessions);
  const adds = num(t.add_sessions);
  return {
    sessions,
    addSessions: adds,
    addRate: rate(adds, sessions),
    openSessions: num(t.open_sessions),
    openRate: rate(num(t.open_sessions), sessions),
    addThenOpenSessions: num(t.add_then_open),
    /** Of the visits that added a dish, the share that then opened the list. */
    checkedRate: rate(num(t.add_then_open), adds),
    removeSessions: num(t.remove_sessions),
    dishesAdded: num(t.dishes_added),
    dishesPerAddingVisit: adds ? Math.round((num(t.dishes_added) / adds) * 10) / 10 : null,
  };
}

export async function categories(db: Db, scope: Scope, range: Range) {
  return rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT category_id, sum(views)::int views FROM analytics_daily_category d
      WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
      GROUP BY category_id ORDER BY views DESC`),
  ).map((r) => ({ categoryId: String(r.category_id), views: num(r.views) }));
}

/** Searches by settled query. Text searched by fewer than 2 sessions rolls into "other". */
export async function searches(db: Db, scope: Scope, range: Range, limit = 50) {
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT query_norm, sum(searches)::int searches, sum(sessions)::int sessions,
        sum(failed_no_match)::int failed_no_match, sum(failed_unavailable)::int failed_unavailable
      FROM analytics_daily_search d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
      GROUP BY query_norm ORDER BY sessions DESC, searches DESC`),
  );
  const shown: { query: string | null; searches: number; sessions: number; failedNotOnMenu: number; failedNotAvailableNow: number }[] = [];
  const other = { query: null, searches: 0, sessions: 0, failedNotOnMenu: 0, failedNotAvailableNow: 0 };
  for (const r of rows) {
    const row = { query: String(r.query_norm), searches: num(r.searches), sessions: num(r.sessions), failedNotOnMenu: num(r.failed_no_match), failedNotAvailableNow: num(r.failed_unavailable) };
    if (row.sessions >= MIN_QUERY_SESSIONS && row.query !== "[redacted]" && shown.length < limit) shown.push(row);
    else {
      other.searches += row.searches;
      other.sessions += row.sessions;
      other.failedNotOnMenu += row.failedNotOnMenu;
      other.failedNotAvailableNow += row.failedNotAvailableNow;
    }
  }
  return { queries: shown, other };
}

export async function promotions(db: Db, scope: Scope, range: Range) {
  return rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT promotion_id, sum(exposed_sessions)::int exposed, sum(engaged_sessions)::int engaged, sum(clicks)::int clicks
      FROM analytics_daily_promotion d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
      GROUP BY promotion_id ORDER BY engaged DESC`),
  ).map((r) => ({
    promotionId: String(r.promotion_id),
    exposedSessions: num(r.exposed),
    engagedSessions: num(r.engaged),
    engagementRate: rate(num(r.engaged), num(r.exposed)),
    bannerClicks: num(r.clicks),
  }));
}

/** One row per local day in the range, for trend charts. Days with no visits are filled with zeros. */
export async function daily(db: Db, scope: Scope, range: Range) {
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT to_char(d.day, 'YYYY-MM-DD') local_day, sum(sessions)::int sessions, sum(dish_views)::int dish_views,
        sum(engaged_sessions)::int engaged_sessions, sum(searches)::int searches,
        (sum(failed_no_match) + sum(failed_unavailable))::int failed_searches, sum(list_add_sessions)::int order_list_sessions
      FROM analytics_daily_branch d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
      GROUP BY d.day ORDER BY d.day`),
  );
  const byDay = new Map(rows.map((r) => [String(r.local_day), r]));
  const out = [];
  for (let t = Date.parse(`${range.from}T00:00:00Z`); t <= Date.parse(`${range.to}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    const r = byDay.get(day) ?? {};
    out.push({
      day,
      sessions: num(r.sessions),
      dishViews: num(r.dish_views),
      engagedSessions: num(r.engaged_sessions),
      searches: num(r.searches),
      failedSearches: num(r.failed_searches),
      orderListSessions: num(r.order_list_sessions),
    });
  }
  return out;
}

/** Brands side by side (platform view), with rates per session so size alone doesn't rank a brand first. */
export async function brands(db: Db, scope: Scope, range: Range) {
  return rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT brand_id, count(DISTINCT branch_id)::int branches, sum(sessions)::int sessions, sum(dish_views)::int dish_views,
        sum(dish_seen)::int dish_seen, sum(engaged_sessions)::int engaged_sessions, sum(searches)::int searches,
        (sum(failed_no_match) + sum(failed_unavailable))::int failed_searches, sum(list_add_sessions)::int order_list_sessions
      FROM analytics_daily_branch d WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
      GROUP BY brand_id ORDER BY sessions DESC`),
  ).map((r) => ({
    brandId: String(r.brand_id),
    branches: num(r.branches),
    sessions: num(r.sessions),
    dishViews: num(r.dish_views),
    viewRate: rate(num(r.dish_views), num(r.dish_seen)),
    engagedRate: rate(num(r.engaged_sessions), num(r.sessions)),
    failedSearchRate: rate(num(r.failed_searches), num(r.searches)),
    orderListSessions: num(r.order_list_sessions),
  }));
}

/**
 * When and how guests visit: visits by the local hour they started and by weekday (with how many of
 * that weekday the range holds, for averages), and by menu language at open and device class.
 */
export async function distribution(db: Db, scope: Scope, range: Range) {
  const rows = rowsOf<{ dimension: string; value: string; sessions: number }>(
    await db.execute(sql`
      SELECT dimension, value, sum(sessions)::int sessions FROM analytics_daily_breakdown d
      WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
      GROUP BY dimension, value ORDER BY sessions DESC, value`),
  );
  const of = (dimension: string) => rows.filter((r) => r.dimension === dimension).map((r) => ({ value: r.value, sessions: num(r.sessions) }));
  const hours = new Map(of("hour").map((r) => [Number(r.value), r.sessions]));
  const dow = new Map(
    rowsOf<{ dow: number; sessions: number }>(
      await db.execute(sql`
        SELECT extract(isodow FROM day)::int dow, sum(sessions)::int sessions FROM analytics_daily_branch d
        WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to} GROUP BY 1`),
    ).map((r) => [num(r.dow), num(r.sessions)]),
  );
  // ISO weekdays: 1 Monday ... 7 Sunday.
  const days = [0, 0, 0, 0, 0, 0, 0];
  for (let t = Date.parse(`${range.from}T00:00:00Z`); t <= Date.parse(`${range.to}T00:00:00Z`); t += 86_400_000) days[(new Date(t).getUTCDay() + 6) % 7]!++;
  return {
    timezone: REPORTING_TZ,
    byHour: Array.from({ length: 24 }, (_, hour) => ({ hour, sessions: hours.get(hour) ?? 0 })),
    byWeekday: days.map((d, i) => ({ weekday: i + 1, days: d, sessions: dow.get(i + 1) ?? 0 })),
    languages: of("language"),
    devices: of("device"),
  };
}

export type Insight =
  | { kind: "rising_dish"; productId: string; views: number; previousViews: number; changePct: number }
  | { kind: "zero_result_search"; query: string; failedSearches: number; sessions: number; notOnMenu: number; notAvailableNow: number }
  | { kind: "promotion_engagement"; promotionId: string; exposedSessions: number; engagedSessions: number; engagementRate: number }
  | {
      kind: "order_list";
      sessions: number;
      visits: number;
      ratePct: number | null;
      previousSessions: number;
      /** Only when both periods have 100 Order list visits. */
      changePct: number | null;
      topProductId: string | null;
      topProductAdds: number;
    };

const pct = (cur: number, prev: number) => Math.round(((cur - prev) / prev) * 1000) / 10;

/**
 * Rule-based insights, never a model's guess: dishes drawing more views than in the earlier period
 * (each period needs 100 views of that dish), searches that found nothing, the most engaging
 * promotion, and Order list use. Every item carries its own counts so the screen can show the
 * sample size. None of these are purchases or sales.
 */
export async function insights(db: Db, scope: Scope, range: Range, opts: CompareOptions = {}) {
  const cmp = comparisonOf(range, opts);
  const cur = await periodFigures(db, scope, range, null);
  const prev = await periodFigures(db, scope, cmp.range, cmp.endsAt);
  const items: Insight[] = [];

  const rising = Object.entries(cur.dishViewsByProduct)
    .map(([productId, views]) => ({ productId, views, previousViews: prev.dishViewsByProduct[productId] ?? 0 }))
    .filter((d) => d.views >= MIN_TREND_OBSERVATIONS && d.previousViews >= MIN_TREND_OBSERVATIONS)
    .map((d) => ({ ...d, changePct: pct(d.views, d.previousViews) }))
    .filter((d) => d.changePct >= RISING_PCT)
    .sort((a, b) => b.changePct - a.changePct)
    .slice(0, 3);
  for (const d of rising) items.push({ kind: "rising_dish", ...d });

  const failed = (await searches(db, scope, range)).queries
    .map((q) => ({ query: q.query ?? "", failedSearches: q.failedNotOnMenu + q.failedNotAvailableNow, sessions: q.sessions, notOnMenu: q.failedNotOnMenu, notAvailableNow: q.failedNotAvailableNow }))
    .filter((q) => q.failedSearches > 0)
    .sort((a, b) => b.failedSearches - a.failedSearches)
    .slice(0, 3);
  for (const q of failed) items.push({ kind: "zero_result_search", ...q });

  const [promo] = (await promotions(db, scope, range))
    .flatMap((p) => (p.engagementRate == null ? [] : [{ ...p, engagementRate: p.engagementRate }]))
    .sort((a, b) => b.engagementRate - a.engagementRate);
  if (promo) items.push({ kind: "promotion_engagement", promotionId: promo.promotionId, exposedSessions: promo.exposedSessions, engagedSessions: promo.engagedSessions, engagementRate: promo.engagementRate });

  if (cur.orderListSessions > 0) {
    const [top] = rowsOf<{ product_id: string; adds: number }>(
      await db.execute(sql`
        SELECT product_id, sum(list_adds)::int adds FROM analytics_daily_dish d
        WHERE ${scopeFilter(scope, "d")} AND day BETWEEN ${range.from} AND ${range.to}
        GROUP BY product_id HAVING sum(list_adds) > 0 ORDER BY adds DESC, product_id LIMIT 1`),
    );
    const trend = cur.orderListSessions >= MIN_TREND_OBSERVATIONS && prev.orderListSessions >= MIN_TREND_OBSERVATIONS;
    items.push({
      kind: "order_list",
      sessions: cur.orderListSessions,
      visits: cur.sessions,
      ratePct: rate(cur.orderListSessions, cur.sessions),
      previousSessions: prev.orderListSessions,
      changePct: trend ? pct(cur.orderListSessions, prev.orderListSessions) : null,
      topProductId: top?.product_id ?? null,
      topProductAdds: num(top?.adds),
    });
  }
  return { comparison: { range: cmp.range, endsAt: cmp.endsAt == null ? null : new Date(cmp.endsAt).toISOString() }, items };
}
