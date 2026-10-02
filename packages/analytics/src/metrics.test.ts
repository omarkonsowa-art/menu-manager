import { describe, expect, it } from "vitest";
import { computeMetrics } from "./metrics";
import type { AnalyticsEvent } from "./types";

let n = 0;
const ev = (name: AnalyticsEvent["name"], f: Partial<AnalyticsEvent> = {}): AnalyticsEvent => ({
  event_id: `e${n++}`,
  name,
  schema_version: 1,
  rule_version: 1,
  occurred_at: n,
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
