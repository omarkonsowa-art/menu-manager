import { sql } from "drizzle-orm";
import type { Db } from "@menu/db";
import { computeMetrics, RULES_V1, type AnalyticsEvent } from "@menu/analytics";
import { rowsOf } from "./schema";
import { dayRange, REPORTING_TZ } from "./time";

const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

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
 * run replaces that day's rows. Run every few minutes for today, and once more after midnight.
 */
export async function rollupDay(db: Db, day: string, tz = REPORTING_TZ): Promise<{ branches: number }> {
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
    for (const table of ["analytics_daily_branch", "analytics_daily_dish", "analytics_daily_category", "analytics_daily_search", "analytics_daily_promotion"]) {
      await db.execute(sql`DELETE FROM ${sql.raw(table)} WHERE day = ${day} AND branch_id = ${branch_id}`);
    }
    await db.execute(sql`
      INSERT INTO analytics_daily_branch VALUES (${day}, ${branch_id}, ${brand_id}, ${m.sessions}, ${m.sessionsWithoutBrowserId},
        ${m.dishViews}, ${m.dishSeen}, ${m.quickCloses}, ${m.categoryViews}, ${m.engagedSessions}, ${activeMs},
        ${m.search.searches}, ${m.search.successful}, ${m.search.noPick}, ${m.search.failedNoMatch}, ${m.search.failedUnavailable},
        ${m.listAddSessions}, ${m.internalExcluded}, ${m.suspectSessions}, ${quarantined}, ${RULES_V1.version}, ${builtAt})`);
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
  }
  return { branches: branches.length };
}
