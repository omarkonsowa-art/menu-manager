import { describe, expect, it } from "vitest";
import { arrange, arrivals, columnOf, isPending, printsOnArrival, isLate, isLater, nextAction, stillCalling, waitingFor, type BoardOrder } from "../apps/dashboard/src/pages/branchBoard";
import { AR } from "../apps/dashboard/src/i18n/ar";

/** The branch's incoming orders screen: columns, the next tap, and which orders ring. */
const now = new Date(Date.UTC(2026, 11, 13, 18, 0));
const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();

function order(id: string, o: Partial<BoardOrder> = {}, prep: Partial<BoardOrder["prep"]> = {}): BoardOrder {
  return {
    id,
    number: `O-261213-${id}`,
    source: "crumb_online",
    channel: "pickup",
    state: "accepted",
    placedAt: ago(2),
    scheduledFor: null,
    notes: null,
    total: 25000,
    paymentType: "cash",
    customer: { name: "Hoda" },
    area: null,
    items: [{ id: `i${id}`, name: "Kofta", quantity: 2, options: [], notes: null }],
    delivery: null,
    ...o,
    prep: { state: "queued", version: 0, readyAt: null, on: "branch", ...prep },
  };
}

describe("columns", () => {
  it("puts each order where the branch is with it", () => {
    expect(columnOf(order("1"), now)).toBe("new");
    expect(columnOf(order("2", {}, { state: "preparing" }), now)).toBe("preparing");
    expect(columnOf(order("3", {}, { state: "ready" }), now)).toBe("ready");
    expect(columnOf(order("4", { state: "completed" }, { state: "handed_off" }), now)).toBe("done");
    expect(columnOf(order("5", { state: "cancelled" }, { state: "cancelled" }), now)).toBe("done");
    // A delivery order is done once the driver has it.
    expect(columnOf(order("6", { channel: "delivery", delivery: { deliveryState: "picked_up" } }, { state: "handed_off", on: "dispatch" }), now)).toBe("done");
  });

  it("lets finished orders leave the screen after a few hours", () => {
    expect(columnOf(order("1", { state: "completed", placedAt: ago(200) }, { state: "handed_off" }), now)).toBeNull();
    // An order still being worked on never leaves, however old.
    expect(columnOf(order("2", { placedAt: ago(500) }, { state: "preparing" }), now)).toBe("preparing");
  });

  it("works oldest first and shows Done newest first", () => {
    const cols = arrange([order("a", { placedAt: ago(1) }), order("b", { placedAt: ago(9) }), order("c", { state: "completed", placedAt: ago(30) }, { state: "handed_off" }), order("d", { state: "completed", placedAt: ago(5) }, { state: "handed_off" })], now);
    expect(cols.new.map((o) => o.id)).toEqual(["b", "a"]);
    expect(cols.done.map((o) => o.id)).toEqual(["d", "c"]);
  });

  it("keeps an order for later apart until it's due", () => {
    const later = order("1", { scheduledFor: new Date(now.getTime() + 120 * 60_000).toISOString() });
    expect(isLater(later, now)).toBe(true);
    expect(isLate(later, now)).toBe(false);
    expect(isLater(order("2", { scheduledFor: new Date(now.getTime() + 30 * 60_000).toISOString() }), now)).toBe(false);
  });

  it("flags orders left waiting", () => {
    expect(isLate(order("1", { placedAt: ago(4) }), now)).toBe(false);
    expect(isLate(order("2", { placedAt: ago(6) }), now)).toBe(true);
    expect(isLate(order("3", { placedAt: ago(20) }, { state: "preparing" }), now)).toBe(false);
    expect(isLate(order("4", { placedAt: ago(31) }, { state: "preparing" }), now)).toBe(true);
  });
});

describe("the next tap", () => {
  it("starts, readies and hands over a pickup order", () => {
    expect(nextAction(order("1"))?.action).toBe("START_PREPARATION");
    expect(nextAction(order("1", {}, { state: "preparing" }))?.action).toBe("MARK_READY");
    expect(nextAction(order("1", {}, { state: "ready" }))).toEqual({ action: "HAND_OFF", label: "Collected|pickup" });
    expect(nextAction(order("1", { state: "cancelled" }))).toBeNull();
  });

  it("leaves a Dispatch delivery to the driver once it's ready, and says what it waits for", () => {
    const ready = order("1", { channel: "delivery", delivery: { deliveryState: "assigned" } }, { state: "ready", on: "dispatch" });
    expect(nextAction(ready)).toBeNull();
    expect(waitingFor(ready)).toBe("Driver on the way to the branch");
    expect(nextAction(order("2", { channel: "delivery" }, { state: "ready" }))?.label).toBe("Handed to driver");
  });

  it("has Arabic for every label", () => {
    const labels = [order("1"), order("2", {}, { state: "preparing" }), order("3", {}, { state: "ready" }), order("4", { channel: "delivery" }, { state: "ready" })].map((o) => nextAction(o)!.label);
    for (const s of ["planning", "assigned", "at_pickup"]) labels.push(waitingFor(order("x", { delivery: { deliveryState: s } }, { state: "ready", on: "dispatch" }))!);
    expect(labels.filter((l) => AR[l] == null)).toEqual([]);
  });
});

describe("new orders", () => {
  it("never rings on the first load, then rings for new unstarted orders only", () => {
    const first = arrivals(null, [order("1")]);
    expect(first.fresh).toEqual([]);
    const next = arrivals(first.seen, [order("1"), order("2"), order("3", { state: "cancelled" }), order("4", {}, { state: "preparing" })]);
    expect(next.fresh.map((o) => o.id)).toEqual(["2"]);
    expect(arrivals(next.seen, [order("2")]).fresh).toEqual([]);
  });

  it("stops calling once someone starts the order", () => {
    const calling = new Set(["1", "2"]);
    expect(stillCalling(calling, [order("1"), order("2", {}, { state: "preparing" })]).map((o) => o.id)).toEqual(["1"]);
  });

  it("rings for an order waiting to be accepted until someone accepts or rejects it, and prints it only once accepted", () => {
    const first = arrivals(null, []);
    const pending = order("5", { state: "pending" });
    const { fresh } = arrivals(first.seen, [pending]);
    expect(fresh.map((o) => o.id)).toEqual(["5"]);
    expect(isPending(pending)).toBe(true);
    expect(printsOnArrival(pending)).toBe(false);
    expect(printsOnArrival(order("6"))).toBe(true);
    expect(columnOf(pending, now)).toBe("new");
    expect(nextAction(pending)).toBeNull();
    const calling = new Set(["5"]);
    expect(stillCalling(calling, [pending]).map((o) => o.id)).toEqual(["5"]);
    expect(stillCalling(calling, [order("5", { state: "cancelled" })])).toEqual([]);
  });
});
