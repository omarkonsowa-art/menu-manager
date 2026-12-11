import type { LoyaltyConfig } from "@crumb/loyalty";

/**
 * The Loyalty settings form, typed the way people read the rules (7 %, EGP 100, ×1.25) and sent the
 * way the API stores them (basis points, piastres, percent). Pure, so tests can run it without a page.
 */
export interface LoyaltyForm {
  enabled: boolean;
  /** Percent of eligible spending that comes back as tokens. */
  rewardPct: string;
  /** What one token takes off, in pounds. */
  tokenValue: string;
  mode: "milestone" | "immediate";
  /** Spending that releases tokens, in pounds. */
  milestone: string;
  /** Months tokens last; empty for never. */
  validity: string;
  /** XP per pound of eligible spending. */
  xpPerPound: string;
  /** Streak multipliers for day 1, 2, 3…, e.g. "1, 1.25, 1.5". */
  ladder: string;
  /** Taken off the multiplier per missed day, e.g. "0.5". */
  decay: string;
  /** Smallest order that keeps a streak, in pounds. */
  minOrder: string;
  freezes: string;
  /** When the loyalty day ends, "HH:MM" from 00:00 to 12:00. */
  dayEnds: string;
  excludeDeliveryFee: boolean;
  note: string;
}

export type FormProblem = "rewardPct" | "tokenValue" | "milestone" | "validity" | "xpPerPound" | "ladder" | "decay" | "minOrder" | "freezes" | "dayEnds";

/** "7,5" and "7.5" both read as 7.5; empty or junk is NaN. */
const num = (s: string) => (/^\s*\d+([.,]\d+)?\s*$/.test(s) ? Number(s.trim().replace(",", ".")) : NaN);
const plain = (n: number) => String(Math.round(n * 1000) / 1000);
const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export function toForm(enabled: boolean, c: LoyaltyConfig, note = ""): LoyaltyForm {
  return {
    enabled,
    rewardPct: plain(c.rewardRateBp / 100),
    tokenValue: plain(c.tokenValueMinor / 100),
    mode: c.issuance.mode,
    milestone: plain((c.issuance.mode === "milestone" ? c.issuance.milestoneMinor : 10_000) / 100),
    validity: c.tokenValidityMonths === null ? "" : String(c.tokenValidityMonths),
    xpPerPound: plain(c.xpRateMilli / 1000),
    ladder: c.streak.ladderPct.map((p) => plain(p / 100)).join(", "),
    decay: plain(c.streak.decayPct / 100),
    minOrder: plain(c.streak.qualifyingMinor / 100),
    freezes: String(c.streak.freezesPerMonth),
    dayEnds: hhmm(c.dayCutoffMinutes),
    excludeDeliveryFee: c.eligibility.excludeDeliveryFee,
    note,
  };
}

/**
 * The configuration to save: the form's numbers over `base` (timezone, levels and ranks stay as they
 * are), or the first field that doesn't read.
 */
export function configFrom(f: LoyaltyForm, base: LoyaltyConfig): LoyaltyConfig | FormProblem {
  const reward = num(f.rewardPct);
  if (!(reward >= 0 && reward <= 50) || Math.abs(Math.round(reward * 100) - reward * 100) > 1e-6) return "rewardPct";
  const token = num(f.tokenValue);
  if (!(token >= 0.01)) return "tokenValue";
  const milestone = num(f.milestone);
  if (f.mode === "milestone" && !(milestone >= 1)) return "milestone";
  const validity = f.validity.trim() === "" ? null : num(f.validity);
  if (validity !== null && !(Number.isInteger(validity) && validity >= 1 && validity <= 120)) return "validity";
  const xp = num(f.xpPerPound);
  if (!(xp >= 0)) return "xpPerPound";
  // Commas separate the steps here, so each step takes a dot for its decimals.
  const ladder = f.ladder.split(/[\s,،;]+/).filter(Boolean).map(num);
  if (!ladder.length || ladder.length > 60 || ladder.some((x, i) => !(x >= 1 && x <= 20) || (i > 0 && x < ladder[i - 1]!))) return "ladder";
  const decay = num(f.decay);
  if (!(decay >= 0 && decay <= 20)) return "decay";
  const minOrder = num(f.minOrder);
  if (!(minOrder >= 0)) return "minOrder";
  const freezes = num(f.freezes);
  if (!(Number.isInteger(freezes) && freezes >= 0 && freezes <= 31)) return "freezes";
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(f.dayEnds);
  const cutoff = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  if (!(m && Number(m[2]) < 60 && cutoff >= 0 && cutoff <= 720)) return "dayEnds";

  return {
    ...base,
    dayCutoffMinutes: cutoff,
    eligibility: { ...base.eligibility, excludeDeliveryFee: f.excludeDeliveryFee },
    rewardRateBp: Math.round(reward * 100),
    tokenValueMinor: Math.round(token * 100),
    issuance: f.mode === "milestone" ? { mode: "milestone", milestoneMinor: Math.round(milestone * 100) } : { mode: "immediate" },
    tokenValidityMonths: validity,
    xpRateMilli: Math.round(xp * 1000),
    streak: {
      ...base.streak,
      ladderPct: ladder.map((x) => Math.round(x * 100)),
      decayPct: Math.round(decay * 100),
      qualifyingMinor: Math.round(minOrder * 100),
      freezesPerMonth: freezes,
    },
  };
}

/** What changed between two saved versions, as field names a person reads (for the history list). */
export function changedFields(before: LoyaltyConfig | null, after: LoyaltyConfig): string[] {
  if (!before) return [];
  const out: string[] = [];
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  if (before.rewardRateBp !== after.rewardRateBp) out.push("Reward");
  if (before.tokenValueMinor !== after.tokenValueMinor) out.push("Token value");
  if (!same(before.issuance, after.issuance)) out.push("Token drops");
  if (before.tokenValidityMonths !== after.tokenValidityMonths) out.push("Token expiry");
  if (before.xpRateMilli !== after.xpRateMilli) out.push("XP");
  if (!same(before.streak, after.streak)) out.push("Streak");
  if (before.dayCutoffMinutes !== after.dayCutoffMinutes || before.timezone !== after.timezone) out.push("Business day");
  if (!same(before.eligibility, after.eligibility)) out.push("Eligible spending");
  if (!same(before.levelThresholds, after.levelThresholds) || !same(before.ranks, after.ranks)) out.push("Levels and ranks");
  return out;
}

/** "×1.25" for 125. */
export const times = (pct: number) => `×${String(pct / 100)}`;
