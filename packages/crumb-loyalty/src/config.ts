/**
 * Crumb Loyalty's program configuration: every number the engine uses, so nothing about one brand is
 * built in. Money is in minor units (piastres for EGP), rates in basis points, multipliers in
 * percent (300 = 3x), XP rates in thousandths. Each saved configuration is a version; orders keep
 * the version they were processed with, so a later change never rewrites history.
 */

import { DEFAULT_STAMP_RULES, stampRuleProblems, type StampRules } from "./stamps";

export interface RankDefinition {
  key: string;
  name: { en: string; ar: string };
  /** The first level of this rank. Ranks are ordered by it; the first starts at level 1. */
  fromLevel: number;
  color: string;
}

export interface LoyaltyConfig {
  timezone: string;
  /** Minutes after midnight when the loyalty business day ends (0 = calendar days, 300 = 5 AM). */
  dayCutoffMinutes: number;

  /** Which parts of an order count as eligible spending. */
  eligibility: { excludeDeliveryFee: boolean };

  /** Monetary reward: this share of eligible spending, in basis points (700 = 7%). */
  rewardRateBp: number;
  /** What one token is worth, in minor units (100 = EGP 1). */
  tokenValueMinor: number;
  /**
   * When accrued reward value becomes tokens: at each completed spending milestone (EGP 100 releases
   * that spending's value: 7 tokens at 7%), or right away as whole tokens. Fractions always carry.
   */
  issuance: { mode: "milestone"; milestoneMinor: number } | { mode: "immediate" };
  /** Tokens lapse this many months after release; null means never. */
  tokenValidityMonths: number | null;

  /** XP per currency unit of eligible spending, in thousandths (1000 = 1 XP per EGP). */
  xpRateMilli: number;

  streak: {
    /** The multiplier for day 1, 2, 3… of a streak (percent); the last step holds from then on. */
    ladderPct: number[];
    /** Taken off the retained multiplier for each missed day (percent, 50 = 0.5x). */
    decayPct: number;
    /** Smallest single order that keeps a streak going (minor units of eligible spending). */
    qualifyingMinor: number;
    /** Whether orders under the minimum still get the multiplier the guest already has. */
    belowMinimumGetsMultiplier: boolean;
    /** Free freezes each calendar month; a freeze covers one missed day without breaking the streak. */
    freezesPerMonth: number;
  };

  /** Cumulative XP to reach each level: [0, 500, …]; index 0 is level 1. Strictly increasing. */
  levelThresholds: number[];
  ranks: RankDefinition[];

  /** The stamp passport: points per piece and pieces per stamp. Missing in versions saved before it; read it with stampRules(). */
  stamps?: StampRules;
}

/** Level thresholds from the launch spec (cumulative XP for levels 1 to 50). */
export const DEFAULT_LEVEL_THRESHOLDS = [
  0, 500, 1_500, 3_000, 5_000, 7_500, 10_500, 14_000, 17_000, 20_000, 25_000, 30_000, 36_000, 43_000, 50_000, 57_000, 64_000, 72_000, 81_000, 90_000, 100_000, 112_000,
  125_000, 140_000, 155_000, 170_000, 185_000, 200_000, 215_000, 230_000, 250_000, 270_000, 292_000, 315_000, 340_000, 365_000, 390_000, 415_000, 442_000, 470_000,
  500_000, 535_000, 570_000, 610_000, 650_000, 710_000, 775_000, 845_000, 920_000, 1_000_000,
];

/** The launch configuration (Mabroom, December 2026). A starting point to measure and adjust, not a finding. */
export const DEFAULT_CONFIG: LoyaltyConfig = {
  timezone: "Africa/Cairo",
  dayCutoffMinutes: 0,
  eligibility: { excludeDeliveryFee: true },
  rewardRateBp: 700,
  tokenValueMinor: 100,
  issuance: { mode: "milestone", milestoneMinor: 10_000 },
  tokenValidityMonths: 12,
  xpRateMilli: 1000,
  streak: { ladderPct: [100, 125, 150, 175, 200, 250, 300], decayPct: 50, qualifyingMinor: 15_000, belowMinimumGetsMultiplier: true, freezesPerMonth: 1 },
  levelThresholds: DEFAULT_LEVEL_THRESHOLDS,
  stamps: DEFAULT_STAMP_RULES,
  ranks: [
    { key: "rookie", name: { en: "Rookie", ar: "مبتدئ" }, fromLevel: 1, color: "#90C23F" },
    { key: "regular", name: { en: "Regular", ar: "زبون دايم" }, fromLevel: 11, color: "#F66115" },
    { key: "insider", name: { en: "Insider", ar: "من أهل البيت" }, fromLevel: 21, color: "#23541C" },
    { key: "vip", name: { en: "VIP", ar: "VIP" }, fromLevel: 31, color: "#FFC926" },
    { key: "legend", name: { en: "Legend", ar: "أسطورة" }, fromLevel: 41, color: "#14110F" },
  ],
};

const int = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/** Everything wrong with a configuration, in plain words; empty when it can be saved. */
export function configProblems(c: LoyaltyConfig): string[] {
  const out: string[] = [];
  try {
    new Intl.DateTimeFormat("en", { timeZone: c.timezone });
  } catch {
    out.push("Pick a real timezone, like Africa/Cairo");
  }
  if (!int(c.dayCutoffMinutes, 0, 12 * 60)) out.push("The business day can end between midnight and noon");
  if (!int(c.rewardRateBp, 0, 5_000)) out.push("The reward rate is from 0% to 50%");
  if (!int(c.tokenValueMinor, 1, 1_000_000)) out.push("A token must be worth at least 0.01");
  if (c.issuance.mode === "milestone" && !int(c.issuance.milestoneMinor, 100, 100_000_000)) out.push("The spending milestone must be at least 1");
  if (c.tokenValidityMonths !== null && !int(c.tokenValidityMonths, 1, 120)) out.push("Tokens last 1 to 120 months, or never");
  if (!int(c.xpRateMilli, 0, 1_000_000)) out.push("The XP rate can't be negative");
  const ladder = c.streak.ladderPct;
  if (!ladder.length || ladder.length > 60 || ladder[0]! < 100 || ladder.some((p, i) => !int(p, 100, 2_000) || (i > 0 && p < ladder[i - 1]!))) out.push("The streak ladder starts at 1x or more and never goes down");
  if (!int(c.streak.decayPct, 0, 2_000)) out.push("The streak decay can't be negative");
  if (!int(c.streak.qualifyingMinor, 0, 100_000_000)) out.push("The streak minimum can't be negative");
  if (!int(c.streak.freezesPerMonth, 0, 31)) out.push("Freezes per month are 0 to 31");
  const t = c.levelThresholds;
  if (t.length < 1 || t.length > 500 || t[0] !== 0 || t.some((x, i) => !Number.isInteger(x) || (i > 0 && x <= t[i - 1]!))) out.push("Level XP starts at 0 and strictly increases");
  const r = c.ranks;
  if (!r.length || r[0]!.fromLevel !== 1 || r.some((x, i) => !x.key || !x.name.en || !x.name.ar || !int(x.fromLevel, 1, t.length) || (i > 0 && x.fromLevel <= r[i - 1]!.fromLevel))) out.push("Ranks start at level 1, go up in order and each has an English and Arabic name");
  if (c.stamps !== undefined) {
    if (!c.stamps || typeof c.stamps !== "object") out.push("The stamp settings aren't in the right shape");
    else out.push(...stampRuleProblems(c.stamps));
  }
  return out;
}
