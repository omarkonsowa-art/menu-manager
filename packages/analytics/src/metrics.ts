import { RULES_V1 } from "./rules";
import type { AnalyticsEvent } from "./types";

export interface SearchOutcomes {
  /** Settled searches: one per search episode (its last query). */
  searches: number;
  /** Committed queries that a later query in the same episode replaced. */
  refinements: number;
  successful: number;
  noPick: number;
  failedNoMatch: number;
  failedUnavailable: number;
}

export interface Metrics {
  /** Distinct events after removing resent copies. */
  events: number;
  duplicatesDropped: number;
  internalExcluded: number;
  rejectedDeltas: number;
  sessions: number;
  /** Distinct browser ids over the whole period; never a sum of shorter periods. */
  uniqueBrowsers: number;
  /** Sessions with no browser id (storage refused or unavailable). */
  sessionsWithoutBrowserId: number;
  /** Sessions that opened the dish (quick closes excluded), summed over dishes. */
  dishViews: number;
  dishViewsByProduct: Record<string, number>;
  dishViewsByPlacement: Record<string, number>;
  quickCloses: number;
  /** Sessions with an impression of the dish, summed over dishes. */
  dishSeen: number;
  categoryViews: number;
  engagedMsBySession: Record<string, number>;
  search: SearchOutcomes;
}

/**
 * Reporting-side counting rules from the spec, applied to raw events as received (retries and
 * resent batches included). Pure, so the same function backs the rollup job and the accuracy tests.
 */
export function computeMetrics(raw: AnalyticsEvent[]): Metrics {
  const seen = new Set<string>();
  const unique: AnalyticsEvent[] = [];
  for (const e of raw) {
    if (seen.has(e.event_id)) continue;
    seen.add(e.event_id);
    unique.push(e);
  }
  const guest = unique.filter((e) => !e.internal);
  const by = (name: AnalyticsEvent["name"]) => guest.filter((e) => e.name === name);

  const sessions = new Set(by("menu_open").map((e) => e.session_id));
  const visitors = new Set(guest.flatMap((e) => (e.visitor_id ? [e.visitor_id] : [])));
  const noId = new Set(by("menu_open").filter((e) => !e.visitor_id).map((e) => e.session_id));

  const quick = new Set(by("item_close").filter((e) => e.quick_close).map((e) => e.open_id));
  const opens = by("item_open").filter((e) => !quick.has(e.open_id));
  const distinctPer = (events: AnalyticsEvent[], key: (e: AnalyticsEvent) => string | undefined) => {
    const pairs = new Set(events.map((e) => `${e.session_id}|${key(e)}`));
    const out: Record<string, number> = {};
    for (const p of pairs) {
      const k = p.slice(p.indexOf("|") + 1);
      out[k] = (out[k] ?? 0) + 1;
    }
    return out;
  };
  const sum = (r: Record<string, number>) => Object.values(r).reduce((a, b) => a + b, 0);
  const dishViewsByProduct = distinctPer(opens, (e) => e.product_id);
  const dishSeenByProduct = distinctPer(by("item_impression"), (e) => e.product_id);
  const categoryViews = distinctPer(by("category_view"), (e) => e.category_id);

  let rejectedDeltas = 0;
  const engagedMsBySession: Record<string, number> = {};
  for (const e of by("active_time")) {
    const ms = e.active_ms ?? 0;
    if (ms < 0 || ms > RULES_V1.maxDeltaMs) {
      rejectedDeltas++;
      continue;
    }
    engagedMsBySession[e.session_id] = (engagedMsBySession[e.session_id] ?? 0) + ms;
  }

  const episodes = new Map<string, AnalyticsEvent[]>();
  for (const e of by("search_query")) {
    const list = episodes.get(e.episode_id!) ?? [];
    list.push(e);
    episodes.set(e.episode_id!, list);
  }
  const pickedEpisodes = new Set(opens.flatMap((e) => (e.episode_id ? [e.episode_id] : [])));
  const search: SearchOutcomes = { searches: episodes.size, refinements: 0, successful: 0, noPick: 0, failedNoMatch: 0, failedUnavailable: 0 };
  for (const [id, queries] of episodes) {
    search.refinements += queries.length - 1;
    const last = queries.reduce((a, b) => (b.occurred_at >= a.occurred_at ? b : a));
    if (pickedEpisodes.has(id)) search.successful++;
    else if (last.result_count === 0) last.reason === "unavailable" ? search.failedUnavailable++ : search.failedNoMatch++;
    else search.noPick++;
  }

  return {
    events: unique.length,
    duplicatesDropped: raw.length - unique.length,
    internalExcluded: unique.length - guest.length,
    rejectedDeltas,
    sessions: sessions.size,
    uniqueBrowsers: visitors.size,
    sessionsWithoutBrowserId: noId.size,
    dishViews: sum(dishViewsByProduct),
    dishViewsByProduct,
    dishViewsByPlacement: distinctPer(opens, (e) => e.placement_id),
    quickCloses: quick.size,
    dishSeen: sum(dishSeenByProduct),
    categoryViews: sum(categoryViews),
    engagedMsBySession,
    search,
  };
}
