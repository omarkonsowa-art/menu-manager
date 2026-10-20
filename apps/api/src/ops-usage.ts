/**
 * Real usage from the vendors, for the super admin's cost page. Both are optional and read-only: without
 * their settings the page falls back to estimates from what the platform records itself.
 *
 *   Cloudflare: menus served per branch, from the guest Worker's Analytics Engine dataset (MENUS_SERVED).
 *     CF_ACCOUNT_ID + CF_ANALYTICS_TOKEN (an API token with Account Analytics: Read), and
 *     MENUS_SERVED_DATASET (menus_served in production, menus_served_staging on staging).
 *   Neon: compute and storage used so far in the current billing period, from the project endpoint.
 *     NEON_API_KEY + NEON_PROJECT_ID.
 */
export interface UsageSources {
  cloudflare?: { accountId: string; token: string; dataset: string } | null;
  neon?: { apiKey: string; projectId: string } | null;
  fetch?: typeof fetch;
}

export function usageSourcesFromEnv(env: Record<string, string | undefined>): UsageSources {
  return {
    cloudflare: env.CF_ACCOUNT_ID && env.CF_ANALYTICS_TOKEN ? { accountId: env.CF_ACCOUNT_ID, token: env.CF_ANALYTICS_TOKEN, dataset: env.MENUS_SERVED_DATASET || "menus_served" } : null,
    neon: env.NEON_API_KEY && env.NEON_PROJECT_ID ? { apiKey: env.NEON_API_KEY, projectId: env.NEON_PROJECT_ID } : null,
  };
}

const DATASET = /^[A-Za-z0-9_]{1,64}$/;
const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");

/** Menus served per branch between two instants, or null when not configured or unreachable. */
export async function servedMenus(src: UsageSources, start: number, end: number): Promise<{ counts: Map<string, number>; error: string | null } | null> {
  const cf = src.cloudflare;
  if (!cf) return null;
  if (!DATASET.test(cf.dataset)) return { counts: new Map(), error: "MENUS_SERVED_DATASET isn't a dataset name" };
  // index1 is the branch id; _sample_interval undoes Analytics Engine's sampling.
  const query = `SELECT index1 AS branch_id, SUM(_sample_interval) AS n FROM ${cf.dataset} WHERE timestamp >= toDateTime('${sqlTime(start)}') AND timestamp < toDateTime('${sqlTime(end)}') GROUP BY branch_id FORMAT JSON`;
  try {
    const res = await (src.fetch ?? fetch)(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cf.accountId)}/analytics_engine/sql`, {
      method: "POST",
      headers: { authorization: `Bearer ${cf.token}` },
      body: query,
    });
    if (!res.ok) return { counts: new Map(), error: `Cloudflare answered ${res.status}` };
    const body = (await res.json()) as { data?: { branch_id: string; n: number | string }[] };
    return { counts: new Map((body.data ?? []).map((r) => [r.branch_id, Math.round(Number(r.n) || 0)])), error: null };
  } catch (e) {
    return { counts: new Map(), error: e instanceof Error ? e.message : "Cloudflare unreachable" };
  }
}

export interface NeonPeriod {
  periodStart: string | null;
  periodEnd: string | null;
  /** Compute-unit hours used this billing period (what Neon bills on the Launch plan). */
  computeHours: number;
  /** Hours any compute was awake. */
  activeHours: number;
  storageGb: number;
  error: string | null;
}

/** Neon's own figures for the current billing period, or null when not configured. */
export async function neonPeriod(src: UsageSources): Promise<NeonPeriod | null> {
  const n = src.neon;
  if (!n) return null;
  const empty = { periodStart: null, periodEnd: null, computeHours: 0, activeHours: 0, storageGb: 0 };
  try {
    const res = await (src.fetch ?? fetch)(`https://console.neon.tech/api/v2/projects/${encodeURIComponent(n.projectId)}`, {
      headers: { authorization: `Bearer ${n.apiKey}`, accept: "application/json" },
    });
    if (!res.ok) return { ...empty, error: `Neon answered ${res.status}` };
    const { project: p } = (await res.json()) as {
      project?: { compute_time_seconds?: number; active_time_seconds?: number; synthetic_storage_size?: number; consumption_period_start?: string; consumption_period_end?: string };
    };
    if (!p) return { ...empty, error: "Neon sent no project" };
    return {
      periodStart: p.consumption_period_start ?? null,
      periodEnd: p.consumption_period_end ?? null,
      computeHours: (p.compute_time_seconds ?? 0) / 3600,
      activeHours: (p.active_time_seconds ?? 0) / 3600,
      storageGb: (p.synthetic_storage_size ?? 0) / 1e9,
      error: null,
    };
  } catch (e) {
    return { ...empty, error: e instanceof Error ? e.message : "Neon unreachable" };
  }
}
