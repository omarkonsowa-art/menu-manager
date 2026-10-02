import { sql, type SQL } from "drizzle-orm";
import type { Db } from "@menu/db";
import { RULES_V1 } from "@menu/analytics";
import { rowsOf } from "./schema";
import { dayRange, REPORTING_TZ } from "./time";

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

const rate = (n: number, base: number) => (base >= MIN_BASE ? Math.round((n / base) * 1000) / 10 : null);

/** Filter on a daily table's branch_id for a scope. */
function scopeFilter(scope: Scope, table: string): SQL {
  if ("branchId" in scope) return sql`${sql.raw(table)}.branch_id = ${scope.branchId}`;
  if ("brandId" in scope) return sql`${sql.raw(table)}.branch_id IN (SELECT DISTINCT branch_id FROM analytics_daily_branch WHERE brand_id = ${scope.brandId})`;
  return sql`true`;
}

/** Filter on raw events for a scope and local-day range. */
function rawFilter(scope: Scope, range: Range): SQL {
  const start = new Date(dayRange(range.from).start).toISOString();
  const end = new Date(dayRange(range.to).end).toISOString();
  const s =
    "branchId" in scope ? sql`branch_id = ${scope.branchId}` : "brandId" in scope ? sql`brand_id = ${scope.brandId}` : sql`true`;
  return sql`${s} AND NOT internal AND occurred_on BETWEEN ${range.from}::date - 1 AND ${range.to}::date + 1 AND occurred_at >= ${start} AND occurred_at < ${end}`;
}

const num = (v: unknown) => Number(v ?? 0);

export async function summary(db: Db, scope: Scope, range: Range) {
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
  return {
    scope,
    range,
    timezone: REPORTING_TZ,
    ruleVersion: RULES_V1.version,
    /** When the rollups were last rebuilt; show it as the data-freshness time. */
    builtAt: t.built_at ? new Date(String(t.built_at)).toISOString() : null,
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
