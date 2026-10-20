/**
 * What running the platform costs, as editable assumptions. Prices are the vendors' public list prices,
 * checked on 15 October 2026 (Cloudflare Workers and R2 pricing pages, Neon pricing page); usage per visit
 * is read from the guest menu code (apps/guest/src/index.ts and client.ts). The super admin can edit every
 * value; once real invoices exist, compare them with the estimate and adjust.
 *
 * All money is in millionths of a US dollar so small per-request prices stay exact integers.
 */
export interface PriceList {
  /** 2 since the per-visit usage was re-measured and the database got its own line (15 October 2026). */
  version: number;
  /** Shown beside every figure, so nobody mistakes an estimate for an invoice. */
  note: string;
  /** Fixed monthly charges (plans, domains), shared across branches by their share of menu visits. */
  fixedMonthlyMicroUsd: Record<string, number>;
  /** Usage prices beyond what the plans include, per million units. */
  perMillionMicroUsd: {
    workerRequests: number;
    cpuMs: number;
    kvReads: number;
    kvWrites: number;
    r2ClassA: number;
    r2ClassB: number;
    queueOperations: number;
    analyticsEngineDataPoints: number;
    databaseRowsWritten: number;
  };
  /** Free monthly allowances that come with the plans, per unit kind. */
  includedPerMonth: Partial<Record<keyof PriceList["perMillionMicroUsd"], number>>;
  /** Storage per GB-month. */
  storagePerGbMonthMicroUsd: { r2: number; database: number };
  /**
   * The Postgres database (Neon). It is billed by the hours it is awake, not per query: it sleeps after
   * `suspendMinutes` without work and wakes on the next query. `plan` 0 = Free (no bill, but a hard
   * monthly allowance), 1 = Launch (pay per compute-hour and GB-month, no minimum).
   */
  database: {
    plan: number;
    computeHourMicroUsd: number;
    /** Compute size while awake, in Neon compute units (0.25 is the smallest). */
    computeUnits: number;
    suspendMinutes: number;
    /** Compute-hours and GB the Free plan includes each month. */
    freeComputeHours: number;
    freeStorageGb: number;
    /**
     * Awake time the recorded activity can't see, per day: the nightly backup and dashboard pages that
     * only read. Measured activity (saves, sign-ins, uptime checks, analytics) is added on top.
     */
    unseenMinutesPerDay: number;
  };
  /** Shown beside dollar totals. Egyptian pounds per US dollar. */
  egpPerUsd: number;
  /** How much of each unit one menu visit uses (read from the guest menu code; see the field notes). */
  perVisit: {
    /** Page, offline helper and menu data (3) plus the "still the live menu?" check every 30 s, ~6 min open (12). */
    workerRequests: number;
    /** KV reads: 5 to open the menu, 3 per live check. */
    kvReads: number;
    /** Snapshot reads from R2 that miss the worker's memory cache. */
    r2ClassB: number;
    /** Dish photos loaded, each one a worker request and an R2 read (kept apart as "photos"). */
    photos: number;
    /** Average CPU time per worker request, in milliseconds. */
    cpuMsPerRequest: number;
    /** With analytics on: the collector script, event batches and the hand-off to the analytics service. */
    analyticsRequests: number;
    eventBatches: number;
    /** Queue operations per batch is 3 (send, read, ack); this is per visit. */
    queueOperations: number;
    analyticsRows: number;
    analyticsEngineDataPoints: number;
  };
  /** One publish: KV pointer writes and an R2 snapshot write. */
  perPublish: { kvWrites: number; r2ClassA: number };
}

export const DATABASE_PLANS = ["Free", "Launch"] as const;

export const DEFAULT_PRICES: PriceList = {
  version: 2,
  note: "Estimates from list prices and the usage each visit makes, not invoices. Check them against the Cloudflare and Neon bills.",
  fixedMonthlyMicroUsd: {
    "Cloudflare Workers Paid (one account, staging and production)": 5_000_000,
    "Domain crumblabs.app (about $14 a year)": 1_200_000,
    "Resend email (Free plan)": 0,
  },
  perMillionMicroUsd: {
    workerRequests: 300_000,
    cpuMs: 20_000,
    kvReads: 500_000,
    kvWrites: 5_000_000,
    r2ClassA: 4_500_000,
    r2ClassB: 360_000,
    queueOperations: 400_000,
    analyticsEngineDataPoints: 250_000,
    databaseRowsWritten: 0,
  },
  includedPerMonth: {
    workerRequests: 10_000_000,
    cpuMs: 30_000_000,
    kvReads: 10_000_000,
    kvWrites: 1_000_000,
    r2ClassA: 1_000_000,
    r2ClassB: 10_000_000,
    queueOperations: 1_000_000,
    analyticsEngineDataPoints: 10_000_000,
  },
  storagePerGbMonthMicroUsd: { r2: 15_000, database: 350_000 },
  database: { plan: 0, computeHourMicroUsd: 106_000, computeUnits: 0.25, suspendMinutes: 5, freeComputeHours: 100, freeStorageGb: 1, unseenMinutesPerDay: 30 },
  egpPerUsd: 52.8,
  perVisit: {
    workerRequests: 15,
    kvReads: 41,
    r2ClassB: 0.5,
    photos: 20,
    cpuMsPerRequest: 3,
    analyticsRequests: 7,
    eventBatches: 3,
    queueOperations: 9,
    analyticsRows: 25,
    analyticsEngineDataPoints: 1,
  },
  perPublish: { kvWrites: 2, r2ClassA: 1 },
};

/** Fill anything missing from an edited list with the defaults, and refuse negative or non-numeric values. */
/** The first price list's fixed Neon charge; the database is now costed from its own usage. */
const OLD_DATABASE_CHARGE = "Postgres (Neon, entry paid plan)";

/**
 * A price list saved before version 2 undercounted each visit (no live checks, no photos) and charged the
 * database as a flat plan. Keep the person's own charges; take the new usage and database model.
 */
export function upgradeStoredPrices(stored: unknown): unknown {
  const src = (stored ?? {}) as Partial<PriceList>;
  if (src.version !== undefined) return stored;
  const { [OLD_DATABASE_CHARGE]: _, ...fixed } = src.fixedMonthlyMicroUsd ?? {};
  return { ...src, perVisit: undefined, fixedMonthlyMicroUsd: Object.keys(fixed).length ? fixed : undefined };
}

export function normalizePrices(input: unknown): PriceList {
  const src = (input ?? {}) as Partial<PriceList>;
  const nonNeg = (v: unknown, fallback: number, at: string) => {
    if (v === undefined) return fallback;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${at} must be a number of 0 or more`);
    return v;
  };
  const group = <K extends "perMillionMicroUsd" | "perVisit" | "perPublish" | "storagePerGbMonthMicroUsd" | "database">(k: K) =>
    Object.fromEntries(Object.entries(DEFAULT_PRICES[k]).map(([f, d]) => [f, nonNeg((src[k] as Record<string, unknown> | undefined)?.[f], d as number, `${k}.${f}`)])) as PriceList[K];
  const fixed = src.fixedMonthlyMicroUsd ?? DEFAULT_PRICES.fixedMonthlyMicroUsd;
  return {
    version: DEFAULT_PRICES.version,
    note: typeof src.note === "string" ? src.note.slice(0, 300) : DEFAULT_PRICES.note,
    fixedMonthlyMicroUsd: Object.fromEntries(Object.entries(fixed).slice(0, 30).map(([k, v]) => [String(k).slice(0, 80), nonNeg(v, 0, `fixedMonthlyMicroUsd.${k}`)])),
    perMillionMicroUsd: group("perMillionMicroUsd"),
    includedPerMonth: Object.fromEntries(
      Object.entries({ ...DEFAULT_PRICES.includedPerMonth, ...(src.includedPerMonth ?? {}) }).map(([k, v]) => [k, nonNeg(v, 0, `includedPerMonth.${k}`)]),
    ),
    storagePerGbMonthMicroUsd: group("storagePerGbMonthMicroUsd"),
    database: { ...group("database"), plan: Math.min(DATABASE_PLANS.length - 1, Math.round(nonNeg((src.database as Record<string, unknown> | undefined)?.plan, DEFAULT_PRICES.database.plan, "database.plan"))) },
    egpPerUsd: nonNeg(src.egpPerUsd, DEFAULT_PRICES.egpPerUsd, "egpPerUsd"),
    perVisit: group("perVisit"),
    perPublish: group("perPublish"),
  };
}
