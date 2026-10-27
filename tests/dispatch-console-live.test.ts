import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { assignConflict, createPositions, createRefresher, isStale, positionFrom, withPositions } from "../apps/dashboard/src/pages/dispatchLive";
import type { DispatchDriver, DispatchTask } from "../apps/dashboard/src/pages/dispatchModel";

/** Live Dispatch's live data layer: the GPS store, folded reloads and conflict messages (vault: specs/Crumb Dispatch console layout, section 15). */
const at = (s: number) => new Date(Date.UTC(2026, 9, 27, 9, 0, s)).toISOString();

function task(id: string, delivery = "planning"): DispatchTask {
  return {
    task: { id, deliveryState: delivery, kitchenState: "ready", predictedReadyAt: null, readyAt: null, codAmount: 0, version: 1, instructions: null, customerComingAt: null, pin: null },
    order: { id: `ord_${id}`, externalRef: `R${id}`, total: 10000, placedAt: at(0) },
    sla: null,
    predictedDeliveryAt: at(0),
    readyWaitMinutes: null,
    rescue: null,
    queue: delivery === "planning" ? "ready_unassigned" : "assigned",
  };
}

function driver(id: string, status: DispatchDriver["status"], location: DispatchDriver["location"] = null): DispatchDriver {
  return { driver: { id, homeBranchId: "br_1", capacityUnits: 4 }, name: `Driver ${id}`, phone: null, status, shift: status === "unavailable" ? null : { id: `sh_${id}`, state: status === "on_break" ? "on_break" : "on_shift", branchId: "br_1" }, run: status === "on_run" ? { id: `run_${id}`, state: "active" } : null, location };
}

describe("GPS store", () => {
  it("keeps each driver's newest point and tells listeners only when something moved", () => {
    const store = createPositions();
    const heard = vi.fn();
    const stop = store.subscribe(heard);
    store.put("d1", { lat: 31.2, lng: 29.9, heading: null, recordedAt: at(10) });
    store.put("d1", { lat: 31.0, lng: 29.0, heading: null, recordedAt: at(5) });
    expect(store.get().get("d1")?.lat).toBe(31.2);
    expect(heard).toHaveBeenCalledTimes(1);
    const before = store.get();
    store.put("d2", { lat: 31.1, lng: 29.8, heading: 90, recordedAt: at(11) });
    expect(store.get()).not.toBe(before);
    stop();
    store.clear();
    expect(store.get().size).toBe(0);
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it("reads driver.location messages and ignores the rest", () => {
    expect(positionFrom({ type: "driver.location", driverId: "d1", lat: 31.2, lng: 29.9, heading: 45, recordedAt: at(1), seq: undefined })).toEqual({ driverId: "d1", position: { lat: 31.2, lng: 29.9, heading: 45, recordedAt: at(1) } });
    expect(positionFrom({ type: "changed", branchId: "br_1" })).toBeNull();
    expect(positionFrom({ type: "driver.location", driverId: "d1", lat: "31", lng: 29.9, recordedAt: at(1) })).toBeNull();
  });

  it("puts newer points on the drivers and leaves older ones alone", () => {
    const drivers = [driver("d1", "available", { lat: 1, lng: 1, heading: null, recordedAt: at(20) }), driver("d2", "on_run"), driver("d3", "available", { lat: 3, lng: 3, heading: null, recordedAt: at(1) })];
    const gps = new Map([
      ["d1", { lat: 9, lng: 9, heading: null, recordedAt: at(10) }],
      ["d2", { lat: 2, lng: 2, heading: null, recordedAt: at(10) }],
      ["d3", { lat: 4, lng: 4, heading: null, recordedAt: at(10) }],
    ]);
    const placed = withPositions(drivers, gps);
    expect(placed.map((d) => d.location?.lat)).toEqual([1, 2, 4]);
    expect(withPositions(drivers, new Map())).toBe(drivers);
  });
});

describe("Folded reloads", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("turns a burst of changes into one reload", async () => {
    const load = vi.fn(async () => {});
    const r = createRefresher(load, 300);
    r.request();
    r.request();
    r.request();
    await vi.advanceTimersByTimeAsync(300);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("never runs two at once, and reloads once more for changes heard during a reload", async () => {
    let finish!: () => void;
    const load = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const r = createRefresher(load, 300);
    r.request();
    await vi.advanceTimersByTimeAsync(300);
    r.request();
    r.request();
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(300);
    expect(load).toHaveBeenCalledTimes(2);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("does nothing once stopped", async () => {
    const load = vi.fn(async () => {});
    const r = createRefresher(load, 300);
    r.request();
    r.stop();
    await vi.advanceTimersByTimeAsync(1000);
    expect(load).not.toHaveBeenCalled();
  });
});

describe("Conflict messages", () => {
  const before = [task("1"), task("2")];

  it("names an order someone else just assigned", () => {
    expect(assignConflict(["1", "2"], "d1", before, { tasks: [task("1"), task("2", "assigned")], drivers: [driver("d1", "available")] })).toEqual({ kind: "order_assigned", order: "#R2" });
  });

  it("names an order that left the queue, from what the console showed before", () => {
    expect(assignConflict(["1"], "d1", before, { tasks: [task("2")], drivers: [driver("d1", "available")] })).toEqual({ kind: "order_gone", order: "#R1" });
  });

  it("names a driver just given another run, or who went off", () => {
    expect(assignConflict(["1"], "d1", before, { tasks: before, drivers: [driver("d1", "on_run")] })).toEqual({ kind: "driver_on_run", driver: "Driver d1" });
    expect(assignConflict(["1"], "d1", before, { tasks: before, drivers: [driver("d1", "on_break")] })).toEqual({ kind: "driver_away", driver: "Driver d1" });
  });

  it("leaves it to the server's message when nothing visible changed", () => {
    expect(assignConflict(["1"], "d1", before, { tasks: before, drivers: [driver("d1", "available")] })).toBeNull();
  });

  it("knows the server's stale-version answers", () => {
    expect(isStale(409, "Someone else changed this run first. Refresh and try again.")).toBe(true);
    expect(isStale(409, "These orders are more than the driver can carry")).toBe(false);
    expect(isStale(400, "Refresh and try again.")).toBe(false);
  });
});
