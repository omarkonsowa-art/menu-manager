export type EventName =
  | "menu_open"
  | "item_impression"
  | "item_open"
  | "item_close"
  | "category_view"
  | "category_select"
  | "search_query"
  | "active_time"
  | "language_switch"
  | "list_add"
  | "list_remove"
  | "list_open"
  | "promotion_impression"
  | "promotion_click";

export type StorageMode = "persistent" | "session_only" | "none";

/** One guest event as the collector sends it. Field names follow the spec's event format. */
export interface AnalyticsEvent {
  event_id: string;
  name: EventName;
  schema_version: 1;
  rule_version: number;
  occurred_at: number;
  page_instance_id: string;
  session_id: string;
  visitor_id: string | null;
  storage_mode: StorageMode;
  publication_id: string;
  branch_id: string;
  brand_id: string;
  qr_id: string | null;
  locale: string;
  /** Set on devices a manager marked as staff; excluded from guest metrics. */
  internal?: boolean;
  product_id?: string;
  placement_id?: string;
  category_id?: string;
  /** item_open: where the tap came from. */
  source?: "card" | "search" | "promotion" | "list";
  /** Promotion whose price the guest saw (resolved in the published snapshot, never re-resolved). */
  promotion_id?: string;
  variant_id?: string;
  /** list_add/list_remove: change in quantity. */
  quantity_delta?: number;
  /** item_open/item_close pair. */
  open_id?: string;
  duration_ms?: number;
  quick_close?: boolean;
  /** Search episode the event belongs to (search_query, and item_open from search). */
  episode_id?: string;
  query_norm?: string;
  result_count?: number;
  /** search_query with zero results: why. */
  reason?: "no_match" | "unavailable";
  active_ms?: number;
}

/** All event names, for validating what arrives. */
export const EVENT_NAMES: readonly EventName[] = [
  "menu_open",
  "item_impression",
  "item_open",
  "item_close",
  "category_view",
  "category_select",
  "search_query",
  "active_time",
  "language_switch",
  "list_add",
  "list_remove",
  "list_open",
  "promotion_impression",
  "promotion_click",
];

export interface Batch {
  sent_at: number;
  events: AnalyticsEvent[];
}
