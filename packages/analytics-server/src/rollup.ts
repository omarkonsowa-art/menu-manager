import { sql } from "drizzle-orm";
import type { Db } from "@menu/db";
import { computeMetrics, RULES_V1, type AnalyticsEvent } from "@menu/analytics";
import { rowsOf } from "./schema";
import { dayRange, localHour, REPORTING_TZ } from "./time";

const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** "ar", "en", ... from a page's lang attribute; "unknown" when missing. */
const languageOf = (locale: string | undefined) => (/^[a-z]{2,3}/i.exec(locale ?? "")?.[0] ?? "unknown").toLowerCase();

/** Raw events of one branch in one local day, as the collector sent them. */
export async function loadDayEvents(db: Db, branchId: string, day: string, tz = REPORTING_TZ): Promise<AnalyticsEvent[]> {
  const { start, end } = dayRange(day, tz);
  const rows = rowsOf<{ event: AnalyticsEvent | string }>(
    await db.execute(sql`
      SELECT event FROM analytics_event
      WHERE occurred_on BETWEEN ${shift(day, -1)} AND ${shift(day, 1)}
        AND branch_id = ${branchId}
        AND occurred_at >= ${new Date(start).toISOString()} AND occurred_at < ${new Date(end).toISOString()}`),
  );
  return rows.map((r) => (typeof r.event === "string" ? (JSON.parse(r.event) as AnalyticsEvent) : r.event));
}

/**
 * Rebuild one local day's rollups for every branch that has events, from raw events, with the
 * same counting rules the accuracy tests check (computeMetrics). Safe to run repeatedly: each
 * run replaces that day's rows in one transaction, and two runs for the same day (the hourly
 * job and a dashboard refresh) take turns instead of interleaving.
 */
export async function rollupDay(outer: Db, day: string, tz = REPORTING_TZ): Promise<{ branches: number }> {
  return outer.transaction(async (tx) => {
    const db = tx as unknown as Db;
    await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`analytics_rollup:${day}`}))`);
    return rebuildDay(db, day, tz);
  });
}

async function rebuildDay(db: Db, day: string, tz: string): Promise<{ branches: number }> {
  const { start, end } = dayRange(day, tz);
  const branches = rowsOf<{ branch_id: string; brand_id: string }>(
    await db.execute(sql`
      SELECT DISTINCT branch_id, brand_id FROM analytics_event
      WHERE occurred_on BETWEEN ${shift(day, -1)} AND ${shift(day, 1)}
        AND occurred_at >= ${new Date(start).toISOString()} AND occurred_at < ${new Date(end).toISOString()}`),
  );
  const builtAt = new Date().toISOString();
  for (const { branch_id, brand_id } of branches) {
    const m = computeMetrics(await loadDayEvents(db, branch_id, day, tz));
    const [{ n: quarantined } = { n: 0 }] = rowsOf<{ n: number }>(
      await db.execute(sql`
        SELECT count(*)::int AS n FROM analytics_quarantine
        WHERE payload->>'branch_id' = ${branch_id}
          AND received_at >= ${new Date(start).toISOString()} AND received_at < ${new Date(end).toISOString()}`),
    );
    const activeMs = Object.values(m.engagedMsBySession).reduce((a, b) => a + b, 0);
    for (const table of ["analytics_daily_branch", "analytics_daily_dish", "analytics_daily_category", "analytics_daily_search", "analytics_daily_promotion", "analytics_daily_breakdown", "analytics_daily_order_list"]) {
      await db.execute(sql`DELETE FROM ${sql.raw(table)} WHERE day = ${day} AND branch_id = ${branch_id}`);
    }
    await db.execute(sql`
      INSERT INTO analytics_daily_branch VALUES (${day}, ${branch_id}, ${brand_id}, ${m.sessions}, ${m.sessionsWithoutBrowserId},
        ${m.dishViews}, ${m.dishSeen}, ${m.quickCloses}, ${m.categoryViews}, ${m.engagedSessions}, ${activeMs},
        ${m.search.searches}, ${m.search.successful}, ${m.search.noPick}, ${m.search.failedNoMatch}, ${m.search.failedUnavailable},
        ${m.listAddSessions}, ${m.internalExcluded}, ${m.suspectSessions}, ${quarantined}, ${RULES_V1.version}, ${builtAt})`);
    const o = m.orderList;
    await db.execute(sql`INSERT INTO analytics_daily_order_list VALUES (${day}, ${branch_id}, ${o.addSessions}, ${o.openSessions},
      ${o.addThenOpenSessions}, ${o.removeSessions}, ${o.dishesAdded})`);
    const products = new Set([...Object.keys(m.dishViewsByProduct), ...Object.keys(m.dishSeenByProduct), ...Object.keys(m.listAddsByProduct)]);
    for (const p of products) {
      await db.execute(sql`INSERT INTO analytics_daily_dish VALUES (${day}, ${branch_id}, ${p},
        ${m.dishViewsByProduct[p] ?? 0}, ${m.dishSeenByProduct[p] ?? 0}, ${m.listAddsByProduct[p] ?? 0})`);
    }
    for (const [c, views] of Object.entries(m.categoryViewsByCategory)) {
      await db.execute(sql`INSERT INTO analytics_daily_category VALUES (${day}, ${branch_id}, ${c}, ${views})`);
    }
    for (const [q, r] of Object.entries(m.searchesByQuery)) {
      await db.execute(sql`INSERT INTO analytics_daily_search VALUES (${day}, ${branch_id}, ${q}, ${r.searches}, ${r.sessions}, ${r.failedNoMatch}, ${r.failedUnavailable})`);
    }
    for (const [p, r] of Object.entries(m.promotions)) {
      await db.execute(sql`INSERT INTO analytics_daily_promotion VALUES (${day}, ${branch_id}, ${p}, ${r.exposedSessions}, ${r.engagedSessions}, ${r.clicks})`);
    }
    // Device class is set by the edge on the stored row, not in the event the collector sent.
    const devices = new Map(
      rowsOf<{ session_id: string; device: string }>(
        await db.execute(sql`
          SELECT session_id, max(device_class) device FROM analytics_event
          WHERE occurred_on BETWEEN ${shift(day, -1)} AND ${shift(day, 1)} AND branch_id = ${branch_id}
            AND occurred_at >= ${new Date(start).toISOString()} AND occurred_at < ${new Date(end).toISOString()}
            AND device_class IS NOT NULL
          GROUP BY session_id`),
      ).map((r) => [r.session_id, r.device]),
    );
    const breakdown = new Map<string, number>();
    const add = (dimension: string, value: string) => breakdown.set(`${dimension}|${value}`, (breakdown.get(`${dimension}|${value}`) ?? 0) + 1);
    for (const [session, s] of Object.entries(m.sessionStarts)) {
      add("hour", String(localHour(s.at, tz)));
      add("language", languageOf(s.locale));
      add("device", devices.get(session) ?? "unknown");
    }
    for (const [k, sessions] of breakdown) {
      const [dimension, value] = k.split("|") as [string, string];
      await db.execute(sql`INSERT INTO analytics_daily_breakdown VALUES (${day}, ${branch_id}, ${dimension}, ${value}, ${sessions})`);
    }
  }
  await db.execute(sql`
    INSERT INTO analytics_rollup_run (id, finished_at, day) VALUES (1, ${new Date().toISOString()}, ${day})
    ON CONFLICT (id) DO UPDATE SET finished_at = excluded.finished_at, day = excluded.day`);
  return { branches: branches.length };
}

/**
 * Days rolled up before the Order list figures existed, newest first, that still have raw events
 * (before `cutoff` they may be gone). The hourly job rebuilds a few each run until none are left.
 */
export async function daysMissingOrderList(db: Db, cutoff: string, limit = 7): Promise<string[]> {
  return rowsOf<{ day: string }>(
    await db.execute(sql`
      SELECT DISTINCT to_char(b.day, 'YYYY-MM-DD') AS day FROM analytics_daily_branch b
      WHERE b.day >= ${cutoff}
        AND NOT EXISTS (SELECT 1 FROM analytics_daily_order_list o WHERE o.day = b.day AND o.branch_id = b.branch_id)
      ORDER BY day DESC LIMIT ${limit}`),
  ).map((r) => r.day);
}
