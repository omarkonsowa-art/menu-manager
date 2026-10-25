import { describe, expect, it } from "vitest";
import { batchCandidates, haversineMeters, recommendDrivers, sequenceStops, travelMinutes, type BatchRules, type PlanDriver, type PlanTask, type Point } from "@crumb/dispatch";

/** Crumb Dispatch optimizer: travel estimates, stop sequencing, driver ranking and two-order batches. */
const now = new Date("2026-10-24T19:00:00Z");
const at = (min: number) => new Date(now.getTime() + min * 60_000);
const branch: Point = { lat: 31.22, lng: 29.95 };
// East along one corridor, and the other way.
const east1: Point = { lat: 31.226, lng: 29.965 };
const east2: Point = { lat: 31.23, lng: 29.975 };
const west: Point = { lat: 31.2, lng: 29.91 };
const rules: BatchRules = { maxOrders: 2, maxReadyHoldMinutes: 5, maxDetourMinutes: 7, maxDetourPercent: 25 };

const task = (id: string, dropoff: Point, o: Partial<PlanTask> = {}): PlanTask => ({ id, branchId: "b1", pickup: branch, dropoff, readyAt: at(10), dueAt: at(45), capacityUnits: 1, codAmount: 0, ...o });
const driver = (id: string, from: Point, o: Partial<PlanDriver> = {}): PlanDriver => ({ id, vehicle: "motorbike", capacityUnits: 4, codLimit: null, cashCommitted: 0, from, freeAt: now, run: null, ...o });

describe("Dispatch optimizer", () => {
  it("estimates travel from distance, slower on foot than by motorbike", () => {
    expect(haversineMeters(branch, branch)).toBe(0);
    expect(haversineMeters(branch, east2)).toBeGreaterThan(2000);
    expect(haversineMeters(branch, east2)).toBeLessThan(3000);
    expect(travelMinutes(branch, east2, "on_foot")).toBeGreaterThan(travelMinutes(branch, east2, "motorbike"));
  });

  it("sequences stops with each pickup before its drop-offs, nearer customer first, the same way every time", () => {
    const tasks = [task("far", east2), task("near", east1)];
    const plan = sequenceStops(branch, now, tasks);
    expect(plan.stops.map((s) => (s.kind === "pickup" ? "pickup" : s.taskId))).toEqual(["pickup", "near", "far"]);
    expect(sequenceStops(branch, now, tasks)).toEqual(plan);
    // Food already with the driver needs no pickup.
    const carried = sequenceStops(east1, now, [task("a", east2, { pickedUp: true }), task("b", west)]);
    expect(carried.stops.filter((s) => s.kind === "pickup")).toHaveLength(1);
    expect(carried.stops[0]).toMatchObject({ kind: "dropoff", taskId: "a" });
  });

  it("keeps pickups first on long runs too, where it inserts instead of trying every order", () => {
    const points = [east1, east2, west, { lat: 31.21, lng: 29.93 }];
    const tasks = points.map((p, i) => task(`t${i}`, p, { branchId: i % 2 ? "b2" : "b1", pickup: i % 2 ? { lat: 31.215, lng: 29.94 } : branch }));
    const plan = sequenceStops(branch, now, tasks);
    expect(plan.stops).toHaveLength(6);
    for (const t of tasks) {
      const pick = plan.stops.findIndex((s) => s.kind === "pickup" && s.branchId === t.branchId);
      const drop = plan.stops.findIndex((s) => s.kind === "dropoff" && s.taskId === t.id);
      expect(pick).toBeGreaterThanOrEqual(0);
      expect(pick).toBeLessThan(drop);
    }
  });

  it("ranks the driver who gets the food to the customer soonest first, and explains it", () => {
    const t = task("t", east1, { readyAt: now });
    const { candidates } = recommendDrivers(t, [driver("far", west), driver("close", branch)], new Set(["far", "close"]), rules);
    expect(candidates.map((c) => c.driverId)).toEqual(["close", "far"]);
    expect(candidates[0]).toMatchObject({ runId: null, taskIds: ["t"], otherDelayMinutes: 0 });
    expect(candidates[0]!.positives).toContainEqual(expect.objectContaining({ code: "healthy_sla" }));
    expect(candidates[0]!.marginMinutes).toBeGreaterThan(candidates[1]!.marginMinutes);
  });

  it("never offers a driver who breaks a hard limit", () => {
    const t = task("t", east1, { capacityUnits: 2, codAmount: 30000 });
    const full = driver("full", branch, { capacityUnits: 1 });
    const cash = driver("cash", branch, { codLimit: 50000, cashCommitted: 25000 });
    const batched = driver("batched", branch, { run: { id: "r1", locked: false, tasks: [task("x", east1), task("y", east2)] } });
    const away = driver("away", branch);
    const { candidates, excluded } = recommendDrivers(t, [full, cash, batched, away], new Set(["full", "cash", "batched"]), rules);
    expect(candidates).toEqual([]);
    expect(excluded).toEqual([
      { driverId: "away", reason: "not_authorized" },
      { driverId: "batched", reason: "batch_full" },
      { driverId: "cash", reason: "over_cash_limit" },
      { driverId: "full", reason: "over_capacity" },
    ]);
  });

  it("adds an order to a driver's run going the same way, but not one the other way", () => {
    const planned = driver("d", branch, { run: { id: "r1", locked: true, tasks: [task("x", east2)] } });
    const same = recommendDrivers(task("t", east1), [planned], new Set(["d"]), rules).candidates[0]!;
    expect(same).toMatchObject({ runId: "r1", taskIds: ["t", "x"] });
    expect(same.positives).toContainEqual({ code: "joins_run", runId: "r1" });
    expect(same.tradeoffs).toContainEqual({ code: "changes_locked_run", runId: "r1" });
    expect(recommendDrivers(task("t", west), [planned], new Set(["d"]), rules).excluded).toEqual([{ driverId: "d", reason: "batch_rules" }]);
  });

  it("proposes two orders on one corridor as a batch with the saving and each customer's delay", () => {
    const tasks = [task("a", east1), task("b", east2), task("c", west)];
    const [best, ...rest] = batchCandidates(tasks, [driver("d", branch)], rules);
    expect(best).toMatchObject({ taskIds: ["a", "b"], driverId: "d" });
    expect(best!.savingMinutes).toBeGreaterThan(0);
    expect(best!.combinedMinutes).toBeLessThan(best!.separateMinutes);
    expect(best!.delayMinutes.a).toBe(0);
    expect(best!.delayMinutes.b).toBeLessThanOrEqual(rules.maxDetourMinutes);
    // Opposite directions are never paired.
    expect(rest.some((p) => p.taskIds.includes("c"))).toBe(false);
  });

  it("won't let ready food wait too long for its batch partner, or batch at all when the limit is one", () => {
    const tasks = [task("a", east1, { readyAt: at(0) }), task("b", east2, { readyAt: at(12) })];
    expect(batchCandidates(tasks, [driver("d", branch)], rules)).toEqual([]);
    expect(batchCandidates([task("a", east1), task("b", east2)], [driver("d", branch)], { ...rules, maxOrders: 1 })).toEqual([]);
    expect(batchCandidates(tasks, [driver("d", branch)], { ...rules, maxReadyHoldMinutes: 15, maxDetourMinutes: 20 })).toHaveLength(1);
  });
});
