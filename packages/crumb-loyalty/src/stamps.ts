import type { LoyaltyConfig } from "./config";

/*
 * The stamp passport (Mabroom brief, Dec 2026). Points are lifetime XP shown as points. Every
 * `piecePoints` of them tears off one piece of a mystery stamp, and `piecesPerStamp` pieces finish
 * it: it gets a postmark, goes into the guest's stamp book for good, and a new blank stamp begins.
 * Pieces are separate from tokens (still a share of spending) and from levels. A piece once
 * earned is never taken back: after a refund the next piece simply waits for points to catch up.
 */

export interface StampRules {
  /** Lifetime points (whole XP) for each piece. */
  piecePoints: number;
  /** Pieces that finish one stamp. */
  piecesPerStamp: number;
}

export const DEFAULT_STAMP_RULES: StampRules = { piecePoints: 100, piecesPerStamp: 6 };

/** The stamp rules of a configuration; versions saved before stamps existed use the defaults. */
export const stampRules = (config: Pick<LoyaltyConfig, "stamps">): StampRules => config.stamps ?? DEFAULT_STAMP_RULES;

/** Pieces that lifetime points reach (before the never-go-back high-water mark is applied). */
export const piecesFromPoints = (rules: StampRules, points: number): number => Math.floor(Math.max(0, points) / rules.piecePoints);

export interface StampProgress {
  /** 1 for the guest's first stamp; the stamp being filled now. */
  stampNumber: number;
  /** Stamps finished (in the book). */
  completed: number;
  /** Pieces of the current stamp collected, 0 to piecesPerStamp - 1. */
  pieces: number;
  piecesPerStamp: number;
  piecePoints: number;
  /** Points toward the next piece (0 to piecePoints - 1) and points still needed (more than piecePoints after a refund). */
  pointsIntoPiece: number;
  pointsToNext: number;
}

/**
 * Where a guest stands: `piecesEarned` is the stored high-water mark (all pieces ever collected),
 * `points` their lifetime points now. The next piece comes at (piecesEarned + 1) x piecePoints.
 */
export function stampProgress(rules: StampRules, piecesEarned: number, points: number): StampProgress {
  const earned = Math.max(0, piecesEarned);
  const nextAt = (earned + 1) * rules.piecePoints;
  const pointsToNext = Math.max(0, nextAt - Math.max(0, points));
  return {
    stampNumber: Math.floor(earned / rules.piecesPerStamp) + 1,
    completed: Math.floor(earned / rules.piecesPerStamp),
    pieces: earned % rules.piecesPerStamp,
    piecesPerStamp: rules.piecesPerStamp,
    piecePoints: rules.piecePoints,
    pointsIntoPiece: Math.max(0, rules.piecePoints - pointsToNext),
    pointsToNext,
  };
}

/**
 * The order a stamp's pieces appear in (0-based piece indexes): the stamp's own order when it is a
 * full arrangement of 0..n-1, else 0, 1, 2… Lets each design reveal the sea first and the landmark last.
 */
export function revealOrder(order: readonly number[] | null | undefined, n: number): number[] {
  if (order && order.length === n && new Set(order).size === n && order.every((i) => Number.isInteger(i) && i >= 0 && i < n)) return [...order];
  return Array.from({ length: n }, (_, i) => i);
}

export function stampRuleProblems(rules: StampRules): string[] {
  const out: string[] = [];
  const int = (v: unknown, min: number, max: number) => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
  if (!int(rules.piecePoints, 1, 1_000_000)) out.push("Each stamp piece needs 1 or more points");
  if (!int(rules.piecesPerStamp, 2, 24)) out.push("A stamp has 2 to 24 pieces");
  return out;
}
