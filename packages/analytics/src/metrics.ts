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

export interface QueryRow {
  /** Settled searches whose last query was this. */
  searches: number;
  sessions: number;
  failedNoMatch: number;
  failedUnavailable: number;
}

export interface PromotionRow {
  exposedSessions: number;
  engagedSessions: number;
  clicks: number;
}

export interface Metrics {
  /** Distinct events after removing resent copies. */
  events: number;
  duplicatesDropped: number;
  internalExcluded: number;
  /** Sessions acting faster than a person can (over 120 events a minute, or dish opens under 300 ms apart). */
  suspectSessions: number;
  rejectedDeltas: number;
  sessions: number;
  /** Each counted session's first menu open: when, and in which menu language. */
  sessionStarts: Record<string, { at: number; locale: string }>;
  /** Distinct browser ids over the whole period; never a sum of shorter periods. */
  uniqueBrowsers: number;
  /** Sessions with a dish view, a search, an Order list action or a promotion tap (spec: engaged sessions). */
  engagedSessions: number;
  /** Sessions with no browser id (storage refused or unavailable). */
  sessionsWithoutBrowserId: number;
  /** Sessions that opened the dish (quick closes excluded), summed over dishes. */
  dishViews: number;
  dishViewsByProduct: Record<string, number>;
  dishViewsByPlacement: Record<string, number>;
  quickCloses: number;
  /** Sessions with an impression of the dish, summed over dishes. */
  dishSeen: number;
  dishSeenByProduct: Record<string, number>;
  /** Sessions that added the dish to the guest's Order list (a reminder, never an order). */
  listAddsByProduct: Record<string, number>;
  /** Sessions that added anything to the Order list. */
  listAddSessions: number;
  /** How guests use the Order list (طلبي), counted in visits. A reminder list, never an order. */
  orderList: OrderListUse;
  categoryViews: number;
  categoryViewsByCategory: Record<string, number>;
  engagedMsBySession: Record<string, number>;
  search: SearchOutcomes;
  searchesByQuery: Record<string, QueryRow>;
  promotions: Record<string, PromotionRow>;
}

export interface OrderListUse {
  /** Visits that added at least one dish. */
  addSessions: number;
  /** Visits that opened the list from the Order button. */
  openSessions: number;
  /** Visits that added a dish and then opened the list in the same visit. */
  addThenOpenSessions: number;
  /** Visits that took a dish off the list (or cleared it). */
  removeSessions: number;
  /** Dishes added, counting quantities (two of a dish is two). */
  dishesAdded: number;
}

/** Order list use from one period's guest events (deduplicated, staff and suspect sessions already out). */
function orderListUse(adds: AnalyticsEvent[], opens: AnalyticsEvent[], removes: AnalyticsEvent[]): OrderListUse {
  const firstAdd = new Map<string, number>();
  for (const e of adds) firstAdd.set(e.session_id, Math.min(firstAdd.get(e.session_id) ?? Infinity, e.occurred_at));
  const addThenOpen = new Set(opens.filter((e) => (firstAdd.get(e.session_id) ?? Infinity) <= e.occurred_at).map((e) => e.session_id));
  return {
    addSessions: firstAdd.size,
    openSessions: new Set(opens.map((e) => e.session_id)).size,
    addThenOpenSessions: addThenOpen.size,
    removeSessions: new Set(removes.map((e) => e.session_id)).size,
    dishesAdded: adds.reduce((a, e) => a + Math.max(0, Number(e.quantity_delta) || 0), 0),
  };
}

const SUSPECT_EVENTS_PER_MINUTE = 120;
const SUSPECT_OPEN_GAP_MS = 300;

/** Sessions no person could produce: too many events in a minute, or dish opens too close together. */
function suspectSessions(events: AnalyticsEvent[]): Set<string> {
  const bySession = new Map<string, AnalyticsEvent[]>();
  for (const e of events) bySession.set(e.session_id, [...(bySession.get(e.session_id) ?? []), e]);
  const out = new Set<string>();
  for (const [id, list] of bySession) {
    const times = list.map((e) => e.occurred_at).sort((a, b) => a - b);
    for (let i = SUSPECT_EVENTS_PER_MINUTE; i < times.length; i++) {
      if (times[i]! - times[i - SUSPECT_EVENTS_PER_MINUTE]! < 60_000) out.add(id);
    }
    const opens = list.filter((e) => e.name === "item_open").map((e) => e.occurred_at).sort((a, b) => a - b);
    for (let i = 1; i < opens.length; i++) if (opens[i]! - opens[i - 1]! < SUSPECT_OPEN_GAP_MS) out.add(id);
  }
  return out;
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
  const notInternal = unique.filter((e) => !e.internal);
  const suspect = suspectSessions(notInternal);
  const guest = notInternal.filter((e) => !suspect.has(e.session_id));
  const by = (name: AnalyticsEvent["name"]) => guest.filter((e) => e.name === name);

  const sessions = new Set(by("menu_open").map((e) => e.session_id));
  const sessionStarts: Record<string, { at: number; locale: string }> = {};
  for (const e of by("menu_open")) {
    const cur = sessionStarts[e.session_id];
    if (!cur || e.occurred_at < cur.at) sessionStarts[e.session_id] = { at: e.occurred_at, locale: e.locale };
  }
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
  const listAddsByProduct = distinctPer(by("list_add"), (e) => e.product_id);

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
  const searchesByQuery: Record<string, QueryRow> = {};
  const querySessions = new Map<string, Set<string>>();
  for (const [id, queries] of episodes) {
    search.refinements += queries.length - 1;
    const last = queries.reduce((a, b) => (b.occurred_at >= a.occurred_at ? b : a));
    const q = last.query_norm ?? "";
    const row = (searchesByQuery[q] ??= { searches: 0, sessions: 0, failedNoMatch: 0, failedUnavailable: 0 });
    row.searches++;
    querySessions.set(q, (querySessions.get(q) ?? new Set()).add(last.session_id));
    row.sessions = querySessions.get(q)!.size;
    if (pickedEpisodes.has(id)) search.successful++;
    else if (last.result_count === 0) {
      if (last.reason === "unavailable") {
        search.failedUnavailable++;
        row.failedUnavailable++;
      } else {
        search.failedNoMatch++;
        row.failedNoMatch++;
      }
    } else search.noPick++;
  }

  // A promotion is engaged by a banner tap, or by opening or saving a dish it discounted at that moment.
  const promotions: Record<string, PromotionRow> = {};
  const promoSessions = (events: AnalyticsEvent[]) => {
    const out = new Map<string, Set<string>>();
    for (const e of events) if (e.promotion_id) out.set(e.promotion_id, (out.get(e.promotion_id) ?? new Set()).add(e.session_id));
    return out;
  };
  const exposed = promoSessions([...by("promotion_impression"), ...by("item_impression")]);
  const engaged = promoSessions([...by("promotion_click"), ...opens, ...by("list_add")]);
  for (const id of new Set([...exposed.keys(), ...engaged.keys()])) {
    promotions[id] = {
      exposedSessions: exposed.get(id)?.size ?? 0,
      engagedSessions: engaged.get(id)?.size ?? 0,
      clicks: by("promotion_click").filter((e) => e.promotion_id === id).length,
    };
  }

  return {
    events: unique.length,
    duplicatesDropped: raw.length - unique.length,
    internalExcluded: unique.length - notInternal.length,
    suspectSessions: suspect.size,
    rejectedDeltas,
    sessions: sessions.size,
    sessionStarts,
    uniqueBrowsers: visitors.size,
    sessionsWithoutBrowserId: noId.size,
    engagedSessions: new Set(
      [...opens, ...by("search_query"), ...by("list_add"), ...by("list_remove"), ...by("list_open"), ...by("promotion_click")]
        .map((e) => e.session_id)
        .filter((id) => sessions.has(id)),
    ).size,
    dishViews: sum(dishViewsByProduct),
    dishViewsByProduct,
    dishViewsByPlacement: distinctPer(opens, (e) => e.placement_id),
    quickCloses: quick.size,
    dishSeen: sum(dishSeenByProduct),
    dishSeenByProduct,
    listAddsByProduct,
    listAddSessions: new Set(by("list_add").map((e) => e.session_id)).size,
    orderList: orderListUse(by("list_add"), by("list_open"), by("list_remove")),
    categoryViews: sum(categoryViews),
    categoryViewsByCategory: categoryViews,
    engagedMsBySession,
    search,
    searchesByQuery,
    promotions,
  };
}
