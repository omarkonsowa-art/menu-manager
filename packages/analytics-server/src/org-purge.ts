import { sql } from "drizzle-orm";
import type { Db } from "@menu/db";
import { rowsOf } from "./schema";

const affected = (r: unknown) => (r as { affectedRows?: number }).affectedRows ?? (r as { rowCount?: number }).rowCount ?? 0;

export interface OrgAnalyticsPurge {
  organizationId: string;
  events: number;
  ips: number;
  quarantine: number;
  searches: number;
}

/**
 * When the platform deletes an organization (apps/api/src/org-deletion.ts), its raw analytics go
 * too (PRD section 16): events, IPs, quarantined payloads naming its brands or branches, and the
 * daily search terms, which are text guests typed. The other daily rollups are counts by id only
 * and stay. Reads the tombstones (core.organizations.purged_at and purged_scope) and records each one
 * done in analytics_purged_org, so later runs skip it. Safe to run every few minutes.
 */
export async function purgeDeletedOrganizations(db: Db): Promise<OrgAnalyticsPurge[]> {
  // The analytics tables can live without the catalog (tests, a separate database): nothing to do.
  const [{ exists } = { exists: false }] = rowsOf<{ exists: boolean }>(
    await db.execute(sql`SELECT to_regclass('core.organizations') IS NOT NULL AS exists`),
  );
  if (!exists) return [];
  const due = rowsOf<{ id: string; scope: { brandIds?: string[]; branchIds?: string[] } | null }>(
    await db.execute(sql`
      SELECT o.id, o.purged_scope AS scope FROM core.organizations o
      WHERE o.purged_at IS NOT NULL AND o.purged_scope IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM analytics_purged_org p WHERE p.organization_id = o.id)`),
  );
  const done: OrgAnalyticsPurge[] = [];
  for (const { id, scope } of due) {
    const brandIds = scope?.brandIds ?? [];
    const branchIds = scope?.branchIds ?? [];
    const ids = [...brandIds, ...branchIds];
    const result: OrgAnalyticsPurge = { organizationId: id, events: 0, ips: 0, quarantine: 0, searches: 0 };
    await db.transaction(async (tx) => {
      if (ids.length) {
        const brands = sql`ARRAY[${sql.join(brandIds.length ? brandIds.map((b) => sql`${b}`) : [sql`''`], sql`, `)}]::text[]`;
        const branches = sql`ARRAY[${sql.join(branchIds.length ? branchIds.map((b) => sql`${b}`) : [sql`''`], sql`, `)}]::text[]`;
        const all = sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[]`;
        result.events = affected(await tx.execute(sql`DELETE FROM analytics_event WHERE brand_id = ANY(${brands}) OR branch_id = ANY(${branches})`));
        result.ips = affected(await tx.execute(sql`DELETE FROM analytics_ip WHERE branch_id = ANY(${branches})`));
        // Quarantined payloads failed validation, so their shape is unknown: match the ids anywhere in them.
        result.quarantine = affected(
          await tx.execute(sql`DELETE FROM analytics_quarantine q WHERE EXISTS (SELECT 1 FROM unnest(${all}) id WHERE strpos(q.payload::text, id) > 0)`),
        );
        result.searches = affected(await tx.execute(sql`DELETE FROM analytics_daily_search WHERE branch_id = ANY(${branches})`));
      }
      await tx.execute(sql`INSERT INTO analytics_purged_org (organization_id, purged_at) VALUES (${id}, now()) ON CONFLICT DO NOTHING`);
    });
    done.push(result);
  }
  return done;
}
