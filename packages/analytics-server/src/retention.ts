import { sql } from "drizzle-orm";
import type { Db } from "@menu/db";
import { forgetPartition, rowsOf } from "./schema";
import { dayRange, localDay, REPORTING_TZ } from "./time";

/** Raw events and quarantine rows are kept this many calendar months; daily rollups are kept (PRD section 16). */
export const RAW_RETENTION_MONTHS = 24;

/**
 * First local day that is still kept: today minus 24 calendar months, clamped to the month's
 * last day (2028-02-29 keeps from 2026-02-28). Everything on earlier days may be deleted.
 */
export function retentionCutoff(now = Date.now(), tz = REPORTING_TZ): string {
  const [y, m, d] = localDay(now, tz).split("-").map(Number) as [number, number, number];
  const months = y * 12 + (m - 1) - RAW_RETENTION_MONTHS;
  const cy = Math.floor(months / 12);
  const cm = (months % 12) + 1;
  const lastDay = new Date(Date.UTC(cy, cm, 0)).getUTCDate();
  return `${cy}-${String(cm).padStart(2, "0")}-${String(Math.min(d, lastDay)).padStart(2, "0")}`;
}

const affected = (r: unknown) => (r as { affectedRows?: number }).affectedRows ?? (r as { rowCount?: number }).rowCount ?? 0;

/**
 * Delete raw events and quarantine rows older than the retention window, but only for days whose
 * rollup exists, so no figure is lost: an event goes once its branch has a daily row for its local
 * day, a quarantine row once any branch has a row for its day. Monthly event partitions left empty
 * are dropped, which gives the space back. Safe to run every few minutes.
 */
export async function applyRetention(db: Db, now = Date.now(), tz = REPORTING_TZ): Promise<{ events: number; quarantine: number; partitionsDropped: number }> {
  const cutoff = retentionCutoff(now, tz);
  const cutoffAt = new Date(dayRange(cutoff, tz).start).toISOString();
  // occurred_on is the UTC day; the extra bound lets Postgres skip every partition still in the window.
  const events = affected(
    await db.execute(sql`
      DELETE FROM analytics_event e
      WHERE e.occurred_on <= ${cutoff} AND e.occurred_at < ${cutoffAt}
        AND EXISTS (SELECT 1 FROM analytics_daily_branch d
                    WHERE d.branch_id = e.branch_id AND d.day = (e.occurred_at AT TIME ZONE ${tz})::date)`),
  );
  const quarantine = affected(
    await db.execute(sql`
      DELETE FROM analytics_quarantine q
      WHERE q.received_at < ${cutoffAt}
        AND EXISTS (SELECT 1 FROM analytics_daily_branch d WHERE d.day = (q.received_at AT TIME ZONE ${tz})::date)`),
  );
  // Partitions are named analytics_event_YYYY_MM; one ending before the cutoff day holds no kept rows.
  const parts = rowsOf<{ name: string }>(
    await db.execute(sql`
      SELECT c.relname AS name FROM pg_inherits i
      JOIN pg_class c ON c.oid = i.inhrelid JOIN pg_class p ON p.oid = i.inhparent
      WHERE p.relname = 'analytics_event'`),
  );
  let partitionsDropped = 0;
  for (const { name } of parts) {
    const m = /^analytics_event_(\d{4})_(\d{2})$/.exec(name);
    if (!m || `${m[1]}-${m[2]}` >= cutoff.slice(0, 7)) continue;
    const [{ any } = { any: true }] = rowsOf<{ any: boolean }>(await db.execute(sql.raw(`SELECT EXISTS (SELECT 1 FROM ${name}) AS any`)));
    if (any) continue;
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${name}`));
    forgetPartition(db, `${m[1]}-${m[2]}`);
    partitionsDropped++;
  }
  return { events, quarantine, partitionsDropped };
}
