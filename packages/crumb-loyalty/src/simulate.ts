import type { LoyaltyConfig } from "./config";
import { EMPTY_GUEST, processOrder, type GuestState, type OrderInput } from "./order";
import { levelFor, wholeXp } from "./progression";
import { pendingValue, valueToMinor } from "./tokens";
import { piecesFromPoints, stampRules } from "./stamps";

/**
 * The program simulator (spec Phase 5): replays guests' real orders under a configuration, in
 * memory, and sums what it would have given. Nothing is written. Bonus XP from badges and
 * challenges, staff corrections and spending are left out: this is what orders alone earn.
 */
export interface SimulationResult {
  guests: number;
  orders: number;
  /** Eligible spending (minor units). */
  eligibleMinor: number;
  xp: number;
  tokensIssued: number;
  /** What the released tokens are worth (minor units): the program's cost if all are spent. */
  tokenCostMinor: number;
  /** Earned but not released yet, at the end (minor units). */
  pendingMinor: number;
  /** tokenCostMinor as basis points of eligible spending. */
  costBp: number;
  /** Orders that got more than ×1, in basis points of all orders. */
  boostedBp: number;
  /** Average streak multiplier over all orders, in percent (100 = ×1). */
  avgMultiplierPct: number;
  /** Guests per rank at the end, in the configuration's rank order. */
  ranks: { key: string; name: { en: string; ar: string }; guests: number }[];
  /** Median level at the end. */
  medianLevel: number;
  /** Stamp pieces and finished stamps the orders reach, over all guests. */
  stampPieces: number;
  stampsCompleted: number;
}

export function simulateProgram(config: LoyaltyConfig, guests: OrderInput[][]): SimulationResult {
  let orders = 0;
  let eligibleMinor = 0;
  let xpMilli = 0;
  let tokensIssued = 0;
  let pending = 0;
  let boosted = 0;
  let pctSum = 0;
  const rankCount = new Map(config.ranks.map((r) => [r.key, 0]));
  const levels: number[] = [];
  const rules = stampRules(config);
  let stampPieces = 0;
  let stampsCompleted = 0;
  let counted = 0;
  for (const list of guests) {
    if (!list.length) continue;
    counted++;
    let state: GuestState = EMPTY_GUEST();
    let guestXp = 0;
    for (const o of [...list].sort((a, b) => a.placedAt.getTime() - b.placedAt.getTime())) {
      const out = processOrder(config, state, o);
      state = out.state;
      orders++;
      eligibleMinor += out.eligibleMinor;
      guestXp += out.xpMilli;
      tokensIssued += out.tokensIssued;
      pctSum += out.multiplierPct;
      if (out.multiplierPct > 100) boosted++;
    }
    xpMilli += guestXp;
    pending += pendingValue(state.accrual);
    const lv = levelFor(config, wholeXp(guestXp));
    const pieces = piecesFromPoints(rules, wholeXp(guestXp));
    stampPieces += pieces;
    stampsCompleted += Math.floor(pieces / rules.piecesPerStamp);
    levels.push(lv.level);
    rankCount.set(lv.rank.key, (rankCount.get(lv.rank.key) ?? 0) + 1);
  }
  const tokenCostMinor = tokensIssued * config.tokenValueMinor;
  levels.sort((a, b) => a - b);
  return {
    guests: counted,
    orders,
    eligibleMinor,
    xp: wholeXp(xpMilli),
    tokensIssued,
    tokenCostMinor,
    pendingMinor: valueToMinor(pending),
    costBp: eligibleMinor ? Math.round((tokenCostMinor * 10_000) / eligibleMinor) : 0,
    boostedBp: orders ? Math.round((boosted * 10_000) / orders) : 0,
    avgMultiplierPct: orders ? Math.round(pctSum / orders) : 100,
    ranks: config.ranks.map((r) => ({ key: r.key, name: r.name, guests: rankCount.get(r.key) ?? 0 })),
    medianLevel: levels.length ? levels[Math.floor((levels.length - 1) / 2)]! : 1,
    stampPieces,
    stampsCompleted,
  };
}
