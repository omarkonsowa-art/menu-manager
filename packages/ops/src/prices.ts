/**
 * What running the platform costs, as editable assumptions. There are no Cloudflare or Neon accounts yet,
 * so these are list prices to verify before relying on them (checked against the vendors' public price
 * pages as remembered on 2 October 2026; prices change). The super admin can edit every value; once real
 * invoices exist, set the fixed monthly amounts from them.
 *
 * All money is in millionths of a US dollar so small per-request prices stay exact integers.
 */
export interface PriceList {
  /** Shown beside every figure, so nobody mistakes an estimate for an invoice. */
  note: string;
  /** Fixed monthly charges (plans, domains, monitoring), shared across branches by their share of menu visits. */
  fixedMonthlyMicroUsd: Record<string, number>;
  /** Usage prices beyond what the plans include, per million units. */
  perMillionMicroUsd: {
    workerRequests: number;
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
  /** How much of each unit one menu visit uses. Measure with `npm run load-test` and update. */
  perVisit: {
    workerRequests: number;
    kvReads: number;
    r2ClassB: number;
    /** Analytics: event batches posted, queue operations (send, read, ack), rows written. */
    eventBatches: number;
    queueOperations: number;
    analyticsRows: number;
    analyticsEngineDataPoints: number;
    /** Optimized dish photos, once photos exist. Kept apart from menu delivery (PRD section 20). */
    mediaBytes: number;
  };
  /** One publish: KV pointer writes and an R2 snapshot write. */
  perPublish: { kvWrites: number; r2ClassA: number };
}

export const DEFAULT_PRICES: PriceList = {
  note: "Estimates from list prices and measured usage per visit, not invoices. Verify prices before quoting them.",
  fixedMonthlyMicroUsd: {
    "Cloudflare Workers paid plan": 5_000_000,
    "Postgres (Neon, entry paid plan)": 19_000_000,
  },
  perMillionMicroUsd: {
    workerRequests: 300_000,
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
    kvReads: 10_000_000,
    kvWrites: 1_000_000,
    r2ClassA: 1_000_000,
    r2ClassB: 10_000_000,
    queueOperations: 1_000_000,
    analyticsEngineDataPoints: 10_000_000,
  },
  storagePerGbMonthMicroUsd: { r2: 15_000, database: 350_000 },
  perVisit: {
    workerRequests: 5,
    kvReads: 2,
    r2ClassB: 1,
    eventBatches: 3,
    queueOperations: 9,
    analyticsRows: 25,
    analyticsEngineDataPoints: 1,
    mediaBytes: 0,
  },
  perPublish: { kvWrites: 2, r2ClassA: 1 },
};

/** Fill anything missing from an edited list with the defaults, and refuse negative or non-numeric values. */
export function normalizePrices(input: unknown): PriceList {
  const src = (input ?? {}) as Partial<PriceList>;
  const nonNeg = (v: unknown, fallback: number, at: string) => {
    if (v === undefined) return fallback;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) throw new Error(`${at} must be a number of 0 or more`);
    return v;
  };
  const group = <K extends "perMillionMicroUsd" | "perVisit" | "perPublish" | "storagePerGbMonthMicroUsd">(k: K) =>
    Object.fromEntries(Object.entries(DEFAULT_PRICES[k]).map(([f, d]) => [f, nonNeg((src[k] as Record<string, unknown> | undefined)?.[f], d as number, `${k}.${f}`)])) as PriceList[K];
  const fixed = src.fixedMonthlyMicroUsd ?? DEFAULT_PRICES.fixedMonthlyMicroUsd;
  return {
    note: typeof src.note === "string" ? src.note.slice(0, 300) : DEFAULT_PRICES.note,
    fixedMonthlyMicroUsd: Object.fromEntries(Object.entries(fixed).slice(0, 30).map(([k, v]) => [String(k).slice(0, 80), nonNeg(v, 0, `fixedMonthlyMicroUsd.${k}`)])),
    perMillionMicroUsd: group("perMillionMicroUsd"),
    includedPerMonth: Object.fromEntries(
      Object.entries({ ...DEFAULT_PRICES.includedPerMonth, ...(src.includedPerMonth ?? {}) }).map(([k, v]) => [k, nonNeg(v, 0, `includedPerMonth.${k}`)]),
    ),
    storagePerGbMonthMicroUsd: group("storagePerGbMonthMicroUsd"),
    perVisit: group("perVisit"),
    perPublish: group("perPublish"),
  };
}
