import { describe, expect, it } from "vitest";
import { impact, isEditable, judge, moveStop, type Leg, type RunStop } from "../apps/dashboard/src/pages/dispatchRun";

/** The route editor in Live Details: which moves are allowed, and what a new order does to customers (vault: specs/Crumb Dispatch console layout, section 6). */
const stop = (id: string, kind: RunStop["kind"], done = false): RunStop => ({ id, kind, branchId: kind === "pickup" ? "br_1" : null, deliveryTaskId: kind === "dropoff" ? id : null, sequence: 0, arrivedAt: null, completedAt: done ? "2026-10-27T10:00:00Z" : null });
const at = (min: number) => new Date(Date.UTC(2026, 9, 27, 20, min)).toISOString();
const leg = (driving: number, tasks: Record<string, [number, number]>): Leg => ({
  stopIds: [],
  drivingMinutes: driving,
  finishAt: at(30),
  tasks: Object.fromEntries(Object.entries(tasks).map(([id, [arrives, margin]]) => [id, { deliveredAt: at(arrives), marginMinutes: margin }])),
});

describe("Route editor moves", () => {
  const stops = [stop("p", "pickup"), stop("a", "dropoff"), stop("b", "dropoff")];
  const order = ["p", "a", "b"];

  it("swaps two drop-offs", () => {
    expect(moveStop(order, stops, 1, 1)).toEqual(["p", "b", "a"]);
    expect(moveStop(order, stops, 2, -1)).toEqual(["p", "b", "a"]);
  });

  it("never puts a drop-off before the pickup, or moves past either end", () => {
    expect(moveStop(order, stops, 1, -1)).toBeNull();
    expect(moveStop(order, stops, 0, 1)).toBeNull();
    expect(moveStop(order, stops, 0, -1)).toBeNull();
    expect(moveStop(order, stops, 2, 1)).toBeNull();
  });

  it("leaves stops already done where they are", () => {
    const done = [stop("p", "pickup", true), stop("a", "dropoff", true), stop("b", "dropoff"), stop("c", "dropoff")];
    expect(moveStop(["p", "a", "b", "c"], done, 2, -1)).toBeNull();
    expect(moveStop(["p", "a", "b", "c"], done, 2, 1)).toEqual(["p", "a", "c", "b"]);
  });

  it("edits only runs that haven't started", () => {
    expect(isEditable("draft")).toBe(true);
    expect(isEditable("locked")).toBe(true);
    expect(isEditable("active")).toBe(false);
  });
});

describe("Route editor impact", () => {
  it("says who arrives later or earlier, and who is now late", () => {
    const before = leg(14, { "1521": [10, 4], "1524": [18, 9] });
    const after = leg(16, { "1521": [17, -3], "1524": [13, 14] });
    expect(impact(before, after)).toEqual([
      { taskId: "1521", deltaMinutes: 7, marginMinutes: -3, newlyLate: true },
      { taskId: "1524", deltaMinutes: -5, marginMinutes: 14, newlyLate: false },
    ]);
    expect(impact(before, before)).toEqual([]);
  });

  it("calls an order not recommended when it makes someone late or drives longer than Crumb's", () => {
    const crumb = leg(14, { "1521": [10, 4], "1524": [18, 9] });
    expect(judge(crumb, leg(16, { "1521": [17, -3], "1524": [13, 14] }))).toEqual({ ok: false, newlyLate: ["1521"], extraDrivingMinutes: 2 });
    expect(judge(crumb, leg(18, { "1521": [12, 2], "1524": [20, 7] }))).toEqual({ ok: false, newlyLate: [], extraDrivingMinutes: 4 });
    expect(judge(crumb, leg(14.6, { "1521": [11, 3], "1524": [18, 9] })).ok).toBe(true);
  });
});
