import { describe, expect, it } from "vitest";
import { computeMetrics } from "./metrics";
import type { AnalyticsEvent } from "./types";

let n = 0;
const ev = (name: AnalyticsEvent["name"], f: Partial<AnalyticsEvent> = {}): AnalyticsEvent => ({
  event_id: `e${n++}`,
  name,
  schema_version: 1,
  rule_version: 1,
  occurred_at: n * 1000,
  page_instance_id: "p",
  session_id: "s1",
  visitor_id: "v1",
  storage_mode: "persistent",
  publication_id: "pub",
  branch_id: "b",
  brand_id: "br",
  qr_id: null,
  locale: "en",
  ...f,
});

describe("reporting rules", () => {
  it("counts Order list use in visits: added, opened, checked after adding, took off", () => {
    const m = computeMetrics([
      // s1 adds two of one dish and one of another, then opens the list and takes one off.
      ev("menu_open"),
      ev("list_add", { product_id: "a", quantity_delta: 2 }),
      ev("list_add", { product_id: "b", quantity_delta: 1 }),
      ev("list_open"),
      ev("list_remove", { product_id: "b", quantity_delta: -1 }),
      // s2 opens the list before adding anything and never comes back to it.
      ev("menu_open", { session_id: "s2" }),
      ev("list_open", { session_id: "s2" }),
      ev("list_add", { session_id: "s2", product_id: "a", quantity_delta: 1 }),
      // s3 only browses.
      ev("menu_open", { session_id: "s3" }),
    ]);
    expect(m.orderList).toEqual({ addSessions: 2, openSessions: 2, addThenOpenSessions: 1, removeSessions: 1, dishesAdded: 4 });
  });

  it("drops resent copies by event id", () => {
    const events = [ev("menu_open"), ev("item_open", { product_id: "a", open_id: "o1" })];
    const m = computeMetrics([...events, ...events]);
    expect(m.duplicatesDropped).toBe(2);
    expect(m.dishViews).toBe(1);
  });

  it("excludes quick closes from dish views", () => {
    const m = computeMetrics([
      ev("menu_open"),
      ev("item_open", { product_id: "a", open_id: "o1" }),
      ev("item_close", { product_id: "a", open_id: "o1", duration_ms: 400, quick_close: true }),
    ]);
    expect(m.dishViews).toBe(0);
    expect(m.quickCloses).toBe(1);
  });

  it("counts a dish once per session across placements, keeping each placement", () => {
    const m = computeMetrics([
      ev("menu_open"),
      ev("item_open", { product_id: "a", placement_id: "best:a", open_id: "o1" }),
      ev("item_open", { product_id: "a", placement_id: "grill:a", open_id: "o2" }),
    ]);
    expect(m.dishViews).toBe(1);
    expect(Object.keys(m.dishViewsByPlacement)).toHaveLength(2);
  });

  it("settles a search episode on its last query and classifies the outcome", () => {
    const m = computeMetrics([
      ev("menu_open"),
      ev("search_query", { episode_id: "x", query_norm: "ko", result_count: 9 }),
      ev("search_query", { episode_id: "x", query_norm: "kofta", result_count: 4 }),
      ev("search_query", { episode_id: "y", query_norm: "sushi", result_count: 0, reason: "no_match" }),
      ev("search_query", { episode_id: "z", query_norm: "hawawshi", result_count: 0, reason: "unavailable" }),
    ]);
    expect(m.search).toEqual({ searches: 3, refinements: 1, successful: 0, noPick: 1, failedNoMatch: 1, failedUnavailable: 1 });
  });

  it("leaves staff devices out and rejects impossible time deltas", () => {
    const m = computeMetrics([
      ev("menu_open", { session_id: "staff", internal: true }),
      ev("menu_open"),
      ev("active_time", { active_ms: 15_000 }),
      ev("active_time", { active_ms: 3_600_000 }),
    ]);
    expect(m.sessions).toBe(1);
    expect(m.internalExcluded).toBe(1);
    expect(m.engagedMsBySession).toEqual({ s1: 15_000 });
    expect(m.rejectedDeltas).toBe(1);
  });
});

describe("suspect traffic", () => {
  it("leaves out a session opening dishes faster than a person can", () => {
    const m = computeMetrics([
      ev("menu_open", { session_id: "bot", occurred_at: 0 }),
      ev("item_open", { session_id: "bot", product_id: "a", open_id: "b1", occurred_at: 1000 }),
      ev("item_open", { session_id: "bot", product_id: "b", open_id: "b2", occurred_at: 1100 }),
      ev("menu_open", { occurred_at: 0 }),
      ev("item_open", { product_id: "a", open_id: "g1", occurred_at: 5000 }),
    ]);
    expect(m.suspectSessions).toBe(1);
    expect(m.sessions).toBe(1);
    expect(m.dishViews).toBe(1);
  });
});

describe("promotions and the Order list", () => {
  it("counts a promotion engaged by a banner tap or by opening a dish it discounted", () => {
    const m = computeMetrics([
      ev("menu_open"),
      ev("promotion_impression", { promotion_id: "happy" }),
      ev("promotion_click", { promotion_id: "happy" }),
      ev("item_open", { product_id: "a", open_id: "o1", promotion_id: "happy" }),
      ev("menu_open", { session_id: "s2" }),
      ev("item_impression", { session_id: "s2", product_id: "a", promotion_id: "happy" }),
      ev("list_add", { session_id: "s2", product_id: "a", quantity_delta: 1 }),
    ]);
    expect(m.promotions.happy).toEqual({ exposedSessions: 2, engagedSessions: 1, clicks: 1 });
    expect(m.listAddsByProduct).toEqual({ a: 1 });
  });
});
