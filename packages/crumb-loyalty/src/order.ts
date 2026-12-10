import type { LoyaltyConfig } from "./config";
import { xpFor } from "./progression";
import { applyOrder, businessDay, type StreakState } from "./streak";
import { accrue, eligibleSpend, type AccrualState } from "./tokens";

/** A guest's loyalty state between orders: what the engine needs to process the next one. */
export interface GuestState {
  xpMilli: number;
  accrual: AccrualState;
  streak: StreakState;
}

export interface OrderInput {
  placedAt: Date;
  subtotal: number;
  discount: number;
  deliveryFee: number;
  tokensPaidMinor?: number;
}

/** What one order earned, for the ledgers and the guest's post-order breakdown. */
export interface OrderOutcome {
  day: string;
  eligibleMinor: number;
  multiplierPct: number;
  baseXpMilli: number;
  xpMilli: number;
  accruedValue: number;
  tokensIssued: number;
  milestones: number;
  streakAdvanced: boolean;
  frozenDays: string[];
  state: GuestState;
}

/**
 * Processes one completed order against a guest's state: the streak decides the XP multiplier, XP
 * comes from eligible spending times it, and tokens accrue at the reward rate whatever the
 * multiplier (spec principle 2). Pure: the caller records the outcome and the new state.
 */
export function processOrder(config: LoyaltyConfig, state: GuestState, order: OrderInput): OrderOutcome {
  const day = businessDay(order.placedAt, config.timezone, config.dayCutoffMinutes);
  const eligibleMinor = eligibleSpend(config, order);
  const streak = applyOrder(config.streak, state.streak, day, eligibleMinor);
  const xp = xpFor(config, eligibleMinor, streak.pct);
  const tokens = accrue(config, state.accrual, eligibleMinor);
  return {
    day,
    eligibleMinor,
    multiplierPct: streak.pct,
    baseXpMilli: xp.baseMilli,
    xpMilli: xp.totalMilli,
    accruedValue: tokens.accruedValue,
    tokensIssued: tokens.tokensIssued,
    milestones: tokens.milestones,
    streakAdvanced: streak.advanced,
    frozenDays: streak.frozen,
    state: { xpMilli: state.xpMilli + xp.totalMilli, accrual: tokens.state, streak: streak.state },
  };
}

export const EMPTY_GUEST = (): GuestState => ({ xpMilli: 0, accrual: { segments: [], fractionValue: 0 }, streak: { lastDay: null, lastDayPct: 100, days: 0, longest: 0, freezeMonth: null, freezesUsed: 0, frozenDays: [] } });
