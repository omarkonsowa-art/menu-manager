/** One synthetic check of one branch's public menu through its QR link. */
export interface UptimeCheck {
  checkedAt: number;
  branchId: string;
  ok: boolean;
  status: number;
  latencyMs: number;
  /** Publication the guest page served, and the one the branch should be serving at that moment. */
  servedPublicationId: string | null;
  livePublicationId: string | null;
  error?: string | null;
}

/** Target from PRD section 15: at least 99.9% per calendar month, about 43.2 minutes down in 30 days. */
export const AVAILABILITY_TARGET = 0.999;
/**
 * A gap longer than this between checks is counted as unmeasured, never as up. The API Worker
 * checks every 30 minutes (UPTIME_EVERY_MINUTES); the extra 5 allow for a late timer.
 */
export const MAX_CHECK_GAP_MS = 35 * 60_000;
/** Publish freshness (PRD 15): guests should see a publish within 30 seconds at most. */
export const MAX_PUBLISH_LAG_MS = 30_000;

export interface BranchAvailability {
  branchId: string;
  checks: number;
  failures: number;
  /** Minutes covered by checks, and minutes judged down (a failed check counts until the next check). */
  measuredMinutes: number;
  downMinutes: number;
  /** Share of the period with checks. Under 95% means the figure can't prove the target either way. */
  coverage: number;
  availability: number | null;
  meetsTarget: boolean | null;
  /** Downtime allowed by the target over the measured minutes, minus downtime used. */
  budgetLeftMinutes: number;
  medianLatencyMs: number | null;
  p95LatencyMs: number | null;
  /** Checks where the guest page still served an older publication than the branch's live one. */
  staleChecks: number;
  lastFailure: { at: number; status: number; error: string | null } | null;
}

const pct = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)]! : null);

/**
 * Availability over [from, to) from synthetic checks. Each check stands for the time until the next one
 * (capped at MAX_CHECK_GAP_MS); time without checks is unmeasured, so a dead checker can't look like
 * perfect uptime.
 */
export function availability(checks: UptimeCheck[], from: number, to: number): BranchAvailability[] {
  const byBranch = new Map<string, UptimeCheck[]>();
  for (const c of checks) if (c.checkedAt >= from && c.checkedAt < to) byBranch.set(c.branchId, [...(byBranch.get(c.branchId) ?? []), c]);
  const periodMin = (to - from) / 60_000;
  return [...byBranch].map(([branchId, list]) => {
    list.sort((a, b) => a.checkedAt - b.checkedAt);
    let measured = 0;
    let down = 0;
    list.forEach((c, i) => {
      const next = list[i + 1]?.checkedAt ?? Math.min(to, c.checkedAt + MAX_CHECK_GAP_MS);
      const span = Math.min(next - c.checkedAt, MAX_CHECK_GAP_MS) / 60_000;
      measured += span;
      if (!c.ok) down += span;
    });
    const latencies = list.filter((c) => c.ok).map((c) => c.latencyMs).sort((a, b) => a - b);
    const failed = list.filter((c) => !c.ok);
    const last = failed.at(-1);
    const avail = measured ? 1 - down / measured : null;
    return {
      branchId,
      checks: list.length,
      failures: failed.length,
      measuredMinutes: Math.round(measured),
      downMinutes: Math.round(down * 10) / 10,
      coverage: Math.min(1, measured / periodMin),
      availability: avail,
      meetsTarget: avail == null || measured / periodMin < 0.95 ? null : avail >= AVAILABILITY_TARGET,
      budgetLeftMinutes: Math.round((measured * (1 - AVAILABILITY_TARGET) - down) * 10) / 10,
      medianLatencyMs: pct(latencies, 0.5),
      p95LatencyMs: pct(latencies, 0.95),
      staleChecks: list.filter((c) => c.ok && c.livePublicationId && c.servedPublicationId !== c.livePublicationId).length,
      lastFailure: last ? { at: last.checkedAt, status: last.status, error: last.error ?? null } : null,
    };
  });
}
