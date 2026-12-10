import type { LoyaltyConfig } from "./config";

/*
 * The daily streak (spec section 6). Two numbers, kept apart: the consecutive qualifying days, which
 * reset when a day is missed without a freeze, and the retained XP multiplier, which only decays a
 * step per missed day and climbs back up the ladder with each qualifying day. Days are business days
 * in the program's timezone and cutoff. Every function here is pure, so replaying a guest's history
 * always gives the same result.
 */

export interface StreakState {
  /** The last business day that counted (qualified or was frozen), YYYY-MM-DD. */
  lastDay: string | null;
  /** The multiplier that day's qualifying orders got (percent). */
  lastDayPct: number;
  /** Consecutive qualifying days up to lastDay. */
  days: number;
  longest: number;
  /** Freezes used in freezeMonth (YYYY-MM); a new month starts with the full allowance. */
  freezeMonth: string | null;
  freezesUsed: number;
  /** Days covered by freezes, newest last (kept for the streak calendar). */
  frozenDays: string[];
}

export const EMPTY_STREAK: StreakState = { lastDay: null, lastDayPct: 100, days: 0, longest: 0, freezeMonth: null, freezesUsed: 0, frozenDays: [] };

type StreakConfig = LoyaltyConfig["streak"];

/** The business day an instant belongs to: the local date after taking off the day's cutoff. */
export function businessDay(at: Date, timeZone: string, cutoffMinutes = 0): string {
  const shifted = new Date(at.getTime() - cutoffMinutes * 60_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(shifted);
}

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
const dayFrom = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);
/** Whole days strictly between two business days. */
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from) - 1;

/** The ladder step strictly above a multiplier, or the top step. */
function stepAbove(ladder: number[], pct: number): number {
  return ladder.find((p) => p > pct) ?? ladder[ladder.length - 1]!;
}

/**
 * Covers missed days with freezes, oldest first, while the month's allowance lasts. Returns the days
 * covered and the freeze bookkeeping after them.
 */
function useFreezes(cfg: StreakConfig, s: StreakState, missed: string[]) {
  let month = s.freezeMonth;
  let used = s.freezesUsed;
  const covered: string[] = [];
  for (const d of missed) {
    const m = d.slice(0, 7);
    if (m !== month) {
      month = m;
      used = 0;
    }
    if (used >= cfg.freezesPerMonth) break;
    used++;
    covered.push(d);
  }
  return { covered, month, used };
}

/** Business days after lastDay and before `day`. */
function missedDays(s: StreakState, day: string): string[] {
  if (!s.lastDay) return [];
  const gap = daysBetween(s.lastDay, day);
  return Array.from({ length: Math.max(0, gap) }, (_, i) => dayFrom(dayNumber(s.lastDay!) + 1 + i));
}

/** The retained multiplier after `uncovered` missed days. */
const decayed = (cfg: StreakConfig, pct: number, uncovered: number) => Math.max(cfg.ladderPct[0]!, pct - cfg.decayPct * uncovered);

export interface StreakView {
  /** Consecutive qualifying days still alive (0 when the streak is broken). */
  days: number;
  /** The multiplier the guest holds right now (after any decay). */
  activePct: number;
  /** What their next qualifying order today would get. */
  nextPct: number;
  /** Whether today already counts. */
  today: boolean;
  longest: number;
  freezesLeft: number;
}

/**
 * Where the streak stands on `day` before any order that day: missed days since the last one are
 * decayed (and frozen, if freezes are left), but nothing is written.
 */
export function streakOn(cfg: StreakConfig, s: StreakState, day: string): StreakView {
  const freezesLeftIn = (month: string | null, used: number) => (month === day.slice(0, 7) ? Math.max(0, cfg.freezesPerMonth - used) : cfg.freezesPerMonth);
  if (!s.lastDay) return { days: 0, activePct: cfg.ladderPct[0]!, nextPct: cfg.ladderPct[0]!, today: false, longest: s.longest, freezesLeft: freezesLeftIn(s.freezeMonth, s.freezesUsed) };
  if (s.lastDay === day) return { days: s.days, activePct: s.lastDayPct, nextPct: s.lastDayPct, today: true, longest: s.longest, freezesLeft: freezesLeftIn(s.freezeMonth, s.freezesUsed) };
  const missed = missedDays(s, day);
  const f = useFreezes(cfg, s, missed);
  const uncovered = missed.length - f.covered.length;
  if (!uncovered) return { days: s.days, activePct: s.lastDayPct, nextPct: stepAbove(cfg.ladderPct, s.lastDayPct), today: false, longest: s.longest, freezesLeft: freezesLeftIn(f.month, f.used) };
  const pct = decayed(cfg, s.lastDayPct, uncovered);
  // A streak that breaks anyway keeps its freezes (see applyOrder).
  return { days: 0, activePct: pct, nextPct: pct <= cfg.ladderPct[0]! ? cfg.ladderPct[0]! : stepAbove(cfg.ladderPct, pct), today: false, longest: s.longest, freezesLeft: freezesLeftIn(s.freezeMonth, s.freezesUsed) };
}

export interface StreakStep {
  state: StreakState;
  /** The multiplier this order earns XP at (percent). */
  pct: number;
  /** Whether this order moved the streak on (first qualifying order of a new day). */
  advanced: boolean;
  /** Days this order's arrival covered with freezes. */
  frozen: string[];
  /** Missed days that broke the streak (0 when it held). */
  broke: number;
}

/**
 * One order on business day `day`. A qualifying order (single order of at least the minimum) on a
 * new day decays any uncovered missed days, then climbs one ladder step; further orders that day
 * share its multiplier. An order under the minimum leaves the streak alone and earns at the multiplier
 * the guest holds (or 1x, per the program). Orders must be applied in business-day order.
 */
export function applyOrder(cfg: StreakConfig, s: StreakState, day: string, eligibleMinor: number): StreakStep {
  const qualifies = eligibleMinor >= cfg.qualifyingMinor;
  const view = streakOn(cfg, s, day);
  if (!qualifies) return { state: s, pct: cfg.belowMinimumGetsMultiplier ? view.activePct : cfg.ladderPct[0]!, advanced: false, frozen: [], broke: 0 };
  if (s.lastDay === day) return { state: s, pct: s.lastDayPct, advanced: false, frozen: [], broke: 0 };
  if (s.lastDay && dayNumber(day) < dayNumber(s.lastDay)) throw new Error(`Streak orders must come in day order (${day} after ${s.lastDay})`);

  const missed = missedDays(s, day);
  const f = useFreezes(cfg, s, missed);
  const uncovered = missed.length - f.covered.length;
  // Freezes are only spent when they save the streak; a streak that breaks anyway keeps them.
  const spend = uncovered === 0 && f.covered.length > 0;
  const freezeMonth = spend ? f.month : s.freezeMonth;
  const freezesUsed = spend ? f.used : s.freezesUsed;
  let pct: number;
  let days: number;
  if (!s.lastDay) {
    pct = cfg.ladderPct[0]!;
    days = 1;
  } else if (uncovered === 0) {
    pct = stepAbove(cfg.ladderPct, s.lastDayPct);
    days = s.days + 1;
  } else {
    const kept = decayed(cfg, s.lastDayPct, uncovered);
    pct = kept <= cfg.ladderPct[0]! ? cfg.ladderPct[0]! : stepAbove(cfg.ladderPct, kept);
    days = 1;
  }
  const frozenDays = spend ? [...s.frozenDays, ...f.covered].slice(-60) : s.frozenDays;
  return {
    state: { lastDay: day, lastDayPct: pct, days, longest: Math.max(s.longest, days), freezeMonth, freezesUsed, frozenDays },
    pct,
    advanced: true,
    frozen: spend ? f.covered : [],
    broke: uncovered,
  };
}
