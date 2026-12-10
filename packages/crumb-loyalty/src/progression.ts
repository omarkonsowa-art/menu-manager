import type { LoyaltyConfig, RankDefinition } from "./config";

/*
 * XP, levels and ranks (spec sections 4, 7, 8). XP is kept in thousandths so multipliers like 1.25x
 * never lose a fraction; guests see whole XP (rounded down). Levels come from lifetime XP alone, so
 * tokens, redemptions and broken streaks never move them.
 */

export const XP_SCALE = 1000;

/** XP an order earns, in thousandths: eligible spending x XP rate x multiplier. */
export function xpFor(config: Pick<LoyaltyConfig, "xpRateMilli">, eligibleMinor: number, multiplierPct: number): { baseMilli: number; totalMilli: number } {
  // minor/100 pounds x rate/1000 XP x 1000 (scale) = minor x rate / 100
  const baseMilli = Math.floor((Math.max(0, eligibleMinor) * config.xpRateMilli) / 100);
  return { baseMilli, totalMilli: Math.floor((baseMilli * multiplierPct) / 100) };
}

/** Whole XP for display. */
export const wholeXp = (milli: number) => Math.floor(milli / XP_SCALE);

export interface LevelView {
  level: number;
  maxLevel: number;
  xp: number;
  /** XP the current level started at, and the next level's threshold (null at the top). */
  levelXp: number;
  nextXp: number | null;
  /** XP still needed for the next level (0 at the top). */
  remaining: number;
  rank: RankDefinition;
  /** The next rank and the level it starts at, or null in the top rank. */
  nextRank: RankDefinition | null;
}

/** The level and rank lifetime XP (whole) reaches. */
export function levelFor(config: Pick<LoyaltyConfig, "levelThresholds" | "ranks">, xp: number): LevelView {
  const t = config.levelThresholds;
  let i = 0;
  while (i + 1 < t.length && xp >= t[i + 1]!) i++;
  const level = i + 1;
  const nextXp = i + 1 < t.length ? t[i + 1]! : null;
  const rankIndex = config.ranks.reduce((best, r, k) => (r.fromLevel <= level ? k : best), 0);
  return {
    level,
    maxLevel: t.length,
    xp,
    levelXp: t[i]!,
    nextXp,
    remaining: nextXp === null ? 0 : nextXp - xp,
    rank: config.ranks[rankIndex]!,
    nextRank: config.ranks[rankIndex + 1] ?? null,
  };
}
