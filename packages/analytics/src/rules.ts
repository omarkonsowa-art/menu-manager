/**
 * Measurement rules v1, from the analytics measurement spec. Every event records the rule
 * version that produced it; changing any number here means a new version, never an edit.
 */
export const RULES_V1 = {
  version: 1,
  /** A card is "seen" after this much continuous foreground visibility... */
  impressionMs: 2000,
  /** ...of at least this share of the card... */
  impressionRatio: 0.5,
  /** ...or, for cards taller than the screen, this share of the viewport. */
  impressionViewportFallback: 0.25,
  /** A category counts once its section holds the reading line this long. */
  categoryMs: 3000,
  /** Reading line, as a fraction of viewport height from the top. */
  readingLine: 0.3,
  /** A dish detail closed sooner than this is a quick close (likely a mis-tap), not a view. */
  quickCloseMs: 1000,
  /** A click/keypress must precede a detail open by at most this long to count as deliberate. */
  deliberateWindowMs: 500,
  /** Engaged time stops this long after the last input. */
  idleMs: 30_000,
  /** active_time deltas are sent this often while active. */
  activeDeltaMs: 15_000,
  /** Server rejects any single delta above this. */
  maxDeltaMs: 20_000,
  /** Typing pause that commits a search query. */
  searchPauseMs: 700,
  searchMinChars: 2,
  searchMaxChars: 60,
  /** A session ends after this much inactivity (and at branch-local midnight). */
  sessionIdleMs: 30 * 60_000,
  visitorIdDays: 180,
  /** Batches are sent at this many events, every activeDeltaMs, and on page hide. */
  batchSize: 20,
} as const;

export type Rules = typeof RULES_V1;
