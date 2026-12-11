import type { LoyaltyConfig } from "./config";

/*
 * The token economy's arithmetic, all in integers. Reward value is counted in "value units": minor
 * units times 10,000, so 7% of any whole-piastre amount is exact and nothing is lost to rounding.
 * Spending waits toward the next milestone as segments that remember the rate they accrued at, so a
 * rate change only affects spending after it (spec 5.3, 5.5).
 */

export const VALUE_SCALE = 10_000;

/** Spending carried toward the next milestone, with the rate it accrued at. */
export interface AccrualSegment {
  spendMinor: number;
  rateBp: number;
}

/** A guest's token accrual state between orders. */
export interface AccrualState {
  /** Spending not yet released, oldest first (milestone mode only). */
  segments: AccrualSegment[];
  /** Released value that didn't make a whole token yet. */
  fractionValue: number;
}

export const EMPTY_ACCRUAL: AccrualState = { segments: [], fractionValue: 0 };

export interface AccrualResult {
  state: AccrualState;
  /** Reward value this order accrued (value units). */
  accruedValue: number;
  /** Whole tokens released by this order. */
  tokensIssued: number;
  /** Milestones this order completed. */
  milestones: number;
}

const valueOf = (s: AccrualSegment) => s.spendMinor * s.rateBp;
const sumSpend = (segs: AccrualSegment[]) => segs.reduce((n, s) => n + s.spendMinor, 0);

/** Pending reward value (value units): carried spending at its own rates, plus fractions of a token. */
export function pendingValue(state: AccrualState): number {
  return state.segments.reduce((n, s) => n + valueOf(s), 0) + state.fractionValue;
}

/** Spending carried toward the next milestone (minor units). */
export const carriedSpend = (state: AccrualState) => sumSpend(state.segments);

/** Value units as minor units, rounded down (for display; the ledger keeps value units). */
export const valueToMinor = (v: number) => Math.floor(v / VALUE_SCALE);

/** Accrues one order's eligible spending and releases whatever tokens it completes. */
export function accrue(config: Pick<LoyaltyConfig, "rewardRateBp" | "tokenValueMinor" | "issuance">, state: AccrualState, eligibleMinor: number): AccrualResult {
  const spend = Math.max(0, Math.floor(eligibleMinor));
  const accruedValue = spend * config.rewardRateBp;
  const tokenValue = config.tokenValueMinor * VALUE_SCALE;

  if (config.issuance.mode === "immediate") {
    const total = state.fractionValue + pendingValue({ segments: state.segments, fractionValue: 0 }) + accruedValue;
    const tokensIssued = Math.floor(total / tokenValue);
    return { state: { segments: [], fractionValue: total - tokensIssued * tokenValue }, accruedValue, tokensIssued, milestones: 0 };
  }

  const milestone = config.issuance.milestoneMinor;
  const segments = [...state.segments.map((s) => ({ ...s })), ...(spend ? [{ spendMinor: spend, rateBp: config.rewardRateBp }] : [])];
  const milestones = Math.floor(sumSpend(segments) / milestone);
  // Release the oldest spending first, at the rates it accrued at.
  let toRelease = milestones * milestone;
  let released = state.fractionValue;
  while (toRelease > 0) {
    const s = segments[0]!;
    const take = Math.min(s.spendMinor, toRelease);
    released += take * s.rateBp;
    s.spendMinor -= take;
    toRelease -= take;
    if (!s.spendMinor) segments.shift();
  }
  const tokensIssued = Math.floor(released / tokenValue);
  return { state: { segments: mergeSegments(segments), fractionValue: released - tokensIssued * tokenValue }, accruedValue, tokensIssued, milestones };
}

/** Joins neighbouring segments at the same rate, so the carried list stays short. */
function mergeSegments(segs: AccrualSegment[]): AccrualSegment[] {
  const out: AccrualSegment[] = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (last && last.rateBp === s.rateBp) last.spendMinor += s.spendMinor;
    else if (s.spendMinor > 0) out.push({ ...s });
  }
  return out;
}

/** Eligible spending of an order (minor units): what was paid for food after discounts, per the program's exclusions. */
export function eligibleSpend(config: Pick<LoyaltyConfig, "eligibility">, order: { subtotal: number; discount: number; deliveryFee: number; tokensPaidMinor?: number }): number {
  const food = order.subtotal - order.discount - (order.tokensPaidMinor ?? 0);
  const fee = config.eligibility.excludeDeliveryFee ? 0 : order.deliveryFee;
  return Math.max(0, food + fee);
}
