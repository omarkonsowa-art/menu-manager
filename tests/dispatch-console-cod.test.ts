import { describe, expect, it } from "vitest";
import { cashRows, cashState, cashSummary, minorOf, type ShiftCash } from "../apps/dashboard/src/pages/dispatchCod";
import { setupLeft, type DispatchDriver, type DispatchTask } from "../apps/dashboard/src/pages/dispatchModel";

/** The console's COD page and the new-branch checklist (vault: specs/Crumb Dispatch console layout, sections 13 and 15). */
const shift = (name: string, o: Partial<ShiftCash> = {}): ShiftCash => ({
  shiftId: `s-${name}`,
  driverId: `d-${name}`,
  name,
  state: "on_shift",
  startedAt: "2026-10-27T08:00:00Z",
  endedAt: null,
  totals: { collected: 0, returned: 0, deposited: 0 },
  expected: 0,
  reconciliation: null,
  ...o,
});
const held = (collected: number) => ({ totals: { collected, returned: 0, deposited: 0 }, expected: collected });
const count = (submitted: number, expected: number, state: "balanced" | "discrepancy" | "approved") => ({ submitted, difference: submitted - expected, state, notes: null, version: 1 });

describe("COD page", () => {
  it("says where each shift's cash stands, as the API decides when it ends", () => {
    expect(cashState(shift("none"))).toBe("ready");
    expect(cashState(shift("out", held(5000)))).toBe("active");
    expect(cashState(shift("short", { ...held(5000), reconciliation: count(4500, 5000, "discrepancy") }))).toBe("review");
    expect(cashState(shift("even", { ...held(5000), reconciliation: count(5000, 5000, "balanced") }))).toBe("ready");
    expect(cashState(shift("ok", { ...held(5000), reconciliation: count(4500, 5000, "approved") }))).toBe("ready");
    // Cash collected after the count means counting again.
    expect(cashState(shift("moved", { ...held(7000), reconciliation: count(5000, 5000, "balanced") }))).toBe("active");
    expect(cashState(shift("done", { ...held(5000), state: "ended", endedAt: "2026-10-27T16:00:00Z", reconciliation: count(5000, 5000, "balanced") }))).toBe("closed");
  });

  it("lists counts to review first, then cash still out, shifts to close and closed ones", () => {
    const rows = cashRows([shift("A", { state: "ended" }), shift("B"), shift("C", held(100)), shift("D", { ...held(100), reconciliation: count(0, 100, "discrepancy") })]);
    expect(rows.map((r) => r.name)).toEqual(["D", "C", "B", "A"]);
  });

  it("adds up the cash still with drivers on shift and the counts waiting on a supervisor", () => {
    expect(cashSummary([shift("A", held(5000)), shift("B", { ...held(2000), reconciliation: count(1000, 2000, "discrepancy") }), shift("C", { ...held(900), state: "ended" })])).toEqual({ held: 7000, drivers: 2, review: 1 });
  });

  it("reads an amount typed in pounds", () => {
    expect(minorOf("120")).toBe(12000);
    expect(minorOf("12.5")).toBe(1250);
    expect(minorOf("12,5")).toBe(1250);
    expect(minorOf("")).toBeNull();
    expect(minorOf("-3")).toBeNull();
    expect(minorOf("abc")).toBeNull();
  });
});

describe("New-branch setup checklist", () => {
  const task = {} as DispatchTask;
  const driver = {} as DispatchDriver;
  it("shows what's left, ticked off by live data, and goes once everything's done", () => {
    const fresh = { location: true, orders: false, drivers: false };
    expect(setupLeft(fresh, [], [])).toEqual(fresh);
    expect(setupLeft(fresh, [task], [])).toEqual({ location: true, orders: true, drivers: false });
    expect(setupLeft(fresh, [task], [driver])).toBeNull();
    expect(setupLeft({ location: false, orders: true, drivers: true }, [task], [driver])).toEqual({ location: false, orders: true, drivers: true });
    expect(setupLeft(null, [], [])).toBeNull();
  });
});
