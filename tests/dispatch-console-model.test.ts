import { describe, expect, it } from "vitest";
import { alertLevel, carrying, driverActivity, foldedGroups, nextScheduled, fleetSummary, GROUPS, initials, mapDriverState, mapFocus, plot, type MapPoints, readyInMinutes, slaBar, sortSection, type DispatchDriver, type DispatchException, type DispatchTask } from "../apps/dashboard/src/pages/dispatchModel";

/** Live Dispatch's queue order, SLA bar, fleet bar and map plot (vault: specs/Crumb Dispatch console layout). */
const NOW = new Date("2026-10-26T20:00:00Z");
const min = (n: number) => new Date(NOW.getTime() + n * 60_000).toISOString();

function task(id: string, over: { queue?: DispatchTask["queue"]; remaining?: number; readyWait?: number | null; predictedReady?: number | null; kitchen?: string; delivery?: string; placed?: number; units?: number } = {}): DispatchTask {
  return {
    task: {
      id,
      deliveryState: over.delivery ?? "planning",
      kitchenState: over.kitchen ?? "preparing",
      predictedReadyAt: over.predictedReady == null ? null : min(over.predictedReady),
      readyAt: null,
      slaTargetAt: min(30),
      slaWarningAt: min(20),
      slaCriticalAt: min(25),
      codAmount: 0,
      capacityUnits: over.units ?? 1,
      version: 1,
      instructions: null,
      customerComingAt: null,
      pin: null,
    },
    order: { id: `ord_${id}`, externalRef: id, total: 10000, placedAt: min(over.placed ?? -30) },
    sla: over.remaining === undefined ? null : { state: over.remaining < 0 ? "late" : "healthy", remainingMinutes: over.remaining },
    predictedDeliveryAt: min(20),
    readyWaitMinutes: over.readyWait ?? null,
    rescue: null,
    queue: over.queue ?? "preparing",
  };
}

function driver(id: string, status: DispatchDriver["status"], shift = true, capacityUnits = 4): DispatchDriver {
  return { driver: { id, homeBranchId: "br_1", capacityUnits }, name: id, phone: null, status, shift: shift ? { id: `sh_${id}`, state: status === "on_break" ? "on_break" : "on_shift", branchId: "br_1" } : null, run: status === "on_run" ? { id: `run_${id}`, state: "active" } : null };
}

describe("Live Dispatch queue", () => {
  it("puts the least SLA left first among at-risk orders", () => {
    const rows = sortSection("at_risk", [task("a", { remaining: 9 }), task("b", { remaining: -2 }), task("c", { remaining: 3 })], NOW);
    expect(rows.map((x) => x.task.id)).toEqual(["b", "c", "a"]);
  });

  it("puts the longest-waiting ready food first", () => {
    const rows = sortSection("ready_unassigned", [task("a", { readyWait: 1 }), task("b", { readyWait: 6 }), task("c", { readyWait: 3 })], NOW);
    expect(rows.map((x) => x.task.id)).toEqual(["b", "c", "a"]);
  });

  it("puts what's ready soonest first in the kitchen, unpredicted last, ties to the earlier order", () => {
    const rows = sortSection("preparing", [task("a", { predictedReady: 8 }), task("b", { predictedReady: null }), task("c", { predictedReady: 2, placed: -10 }), task("d", { predictedReady: 2, placed: -20 })], NOW);
    expect(rows.map((x) => x.task.id)).toEqual(["d", "c", "a", "b"]);
  });

  it("counts minutes until ready, and none once ready", () => {
    expect(readyInMinutes(task("a", { predictedReady: 4 }), NOW)).toBe(4);
    expect(readyInMinutes(task("a", { predictedReady: -3 }), NOW)).toBe(0);
    expect(readyInMinutes(task("a", { kitchen: "ready" }), NOW)).toBe(0);
    expect(readyInMinutes(task("a"), NOW)).toBeNull();
  });

  it("places the SLA bar between order time and target, with the warning and critical marks", () => {
    // Placed 30 min ago, target in 30: halfway. Warning at 50 of 60 min, critical at 55.
    const bar = slaBar(task("a"), NOW)!;
    expect(bar.done).toBeCloseTo(0.5);
    expect(bar.warning).toBeCloseTo(50 / 60);
    expect(bar.critical).toBeCloseTo(55 / 60);
    expect(slaBar(task("a"), new Date(min(90)))!.done).toBe(1);
    const noSla = task("b");
    noSla.task.slaTargetAt = null;
    expect(slaBar(noSla, NOW)).toBeNull();
  });
});

describe("Live Dispatch fleet bar", () => {
  it("counts drivers on shift, orders ready soon, on-time share and capacity used", () => {
    const tasks = [
      task("a", { queue: "on_route", delivery: "picked_up", remaining: 10, units: 2 }),
      task("b", { queue: "at_risk", remaining: -1 }),
      task("c", { predictedReady: 10, remaining: 20 }),
      task("d", { predictedReady: 40, remaining: 25 }),
    ];
    const drivers = [driver("free", "available"), driver("out", "on_run"), driver("rest", "on_break"), driver("home", "unavailable", false)];
    const runs: MapPoints["runs"] = [
      { id: "r1", driverId: "out", state: "active", stops: [] },
      { id: "r2", driverId: "free", state: "draft", stops: [] },
    ];
    expect(fleetSummary(tasks, drivers, NOW, runs)).toEqual({ drivers: 3, available: 1, busy: 1, activeRuns: 1, onBreak: 1, active: 4, atRisk: 1, readySoon: 1, onTime: 75, load: 17 });
  });

  it("leaves shares out when there's nothing to judge them by", () => {
    const s = fleetSummary([], [driver("home", "unavailable", false)], NOW);
    expect(s.onTime).toBeNull();
    expect(s.load).toBeNull();
  });
});

describe("Live Dispatch queue groups", () => {
  it("puts what needs action first, then what's coming, then what's moving", () => {
    expect(GROUPS.map((g) => [g.key, g.sections.map((s) => s.key)])).toEqual([
      ["needs_action", ["at_risk", "ready_unassigned"]],
      ["upcoming", ["preparing", "scheduled"]],
      ["active", ["assigned", "on_route"]],
    ]);
    expect(GROUPS.flatMap((g) => g.sections).filter((s) => s.open).map((s) => s.key)).toEqual(["at_risk", "ready_unassigned", "preparing"]);
  });
});

describe("Scheduled orders", () => {
  const ahead = (id: string, at: number): DispatchTask => ({ ...task(id, { queue: "scheduled", kitchen: "queued" }), order: { ...task(id).order, scheduledFor: min(at) } });

  it("lists them by when they're wanted and names the next one", () => {
    const rows = [ahead("late", 240), ahead("soon", 90), ahead("mid", 150)];
    expect(sortSection("scheduled", rows, NOW).map((x) => x.task.id)).toEqual(["soon", "mid", "late"]);
    expect(nextScheduled([...rows, task("now", { queue: "preparing" })])).toBe(min(90));
    expect(nextScheduled([task("now", { queue: "preparing" })])).toBeNull();
  });

  it("leaves them out of the active orders until they're due", () => {
    expect(fleetSummary([ahead("a", 120), task("b", { queue: "preparing" })], [], NOW).active).toBe(1);
  });
});

describe("Live Dispatch map with no drivers on it", () => {
  const located = (d: DispatchDriver): DispatchDriver => ({ ...d, location: { lat: 30, lng: 31, heading: null, recordedAt: NOW.toISOString() } });
  it("says why: none set up, none on shift, or no location yet", () => {
    expect(mapDriverState([])).toBe("no_drivers");
    expect(mapDriverState([driver("home", "unavailable", false)])).toBe("none_on_shift");
    expect(mapDriverState([driver("a", "available"), driver("home", "unavailable", false)])).toBe("waiting_for_location");
    expect(mapDriverState([located(driver("a", "available")), driver("b", "available")])).toBeNull();
  });
});

describe("Live Dispatch map and alerts", () => {
  it("writes driver initials", () => {
    expect(initials("Ahmed Hassan")).toBe("AH");
    expect(initials("karim")).toBe("KA");
    expect(initials("محمد علي")).toBe("مع");
    expect(initials("  ")).toBe("?");
  });

  it("plots points north up, to scale, inside the margin", () => {
    const p = plot([
      { id: "west", lat: 31.2, lng: 29.9 },
      { id: "east", lat: 31.2, lng: 30.0 },
      { id: "north", lat: 31.25, lng: 29.95 },
    ]);
    expect(p.get("west")!.x).toBeCloseTo(10);
    expect(p.get("east")!.x).toBeCloseTo(90);
    expect(p.get("north")!.y).toBeLessThan(p.get("west")!.y);
    for (const v of p.values()) for (const c of [v.x, v.y]) {
      expect(c).toBeGreaterThanOrEqual(10);
      expect(c).toBeLessThanOrEqual(90);
    }
    expect(plot([{ id: "one", lat: 31, lng: 30 }]).get("one")).toEqual({ x: 50, y: 50 });
  });

  it("raises the alert button to red only for exceptions that need someone", () => {
    const e = (severity: DispatchException["severity"], state: DispatchException["state"] = "open"): DispatchException => ({ id: 1, category: "gps_lost", severity, state, deliveryTaskId: null, driverId: null, recommendedAction: "", openedAt: NOW.toISOString() });
    expect(alertLevel([])).toBe("none");
    expect(alertLevel([e("warning")])).toBe("warning");
    expect(alertLevel([e("warning"), e("action_required")])).toBe("critical");
    expect(alertLevel([e("critical", "resolved")])).toBe("none");
  });
});

describe("Live Dispatch map focus", () => {
  const points: MapPoints = {
    branches: [{ id: "br_1", point: { lat: 31.2, lng: 29.9 } }],
    tasks: ["a", "b", "c"].map((id) => ({ id, point: { lat: 31.21, lng: 29.91 } })),
    runs: [
      { id: "r1", driverId: "ahmed", state: "active", stops: [{ kind: "pickup", id: "br_1", done: true }, { kind: "dropoff", id: "a", done: true }, { kind: "dropoff", id: "b", done: false }] },
      { id: "r2", driverId: "karim", state: "draft", stops: [{ kind: "pickup", id: "br_1", done: false }, { kind: "dropoff", id: "c", done: false }] },
    ],
  };
  const drivers = [driver("ahmed", "on_run"), driver("karim", "available")];

  it("counts drop-offs still ahead on runs the driver was given, not plans", () => {
    expect(carrying(points, "ahmed")).toBe(1);
    expect(carrying(points, "karim")).toBe(0);
  });

  it("keeps an order's branch, run and driver bright", () => {
    const f = mapFocus({ kind: "order", id: "c" }, points, drivers, "br_1")!;
    expect([...f.tasks]).toEqual(["c"]);
    expect([...f.runs]).toEqual(["r2"]);
    expect([...f.drivers]).toEqual(["karim"]);
    expect([...f.branches]).toEqual(["br_1"]);
  });

  it("keeps a driver's runs, their stops and home branch bright", () => {
    const f = mapFocus({ kind: "driver", id: "ahmed" }, points, drivers, "br_1")!;
    expect([...f.runs]).toEqual(["r1"]);
    expect([...f.tasks].sort()).toEqual(["a", "b"]);
    expect(f.drivers.has("karim")).toBe(false);
    expect(mapFocus(null, points, drivers, "br_1")).toBeNull();
  });
});

describe("Driver markers", () => {
  it("say whether a driver is idle, on an order or on the way back", () => {
    expect(driverActivity(driver("a", "available"))).toBe("idle");
    expect(driverActivity({ ...driver("a", "available"), returning: true })).toBe("returning");
    expect(driverActivity(driver("a", "reserved"))).toBe("picking_up");
    expect(driverActivity(driver("a", "at_pickup"))).toBe("picking_up");
    expect(driverActivity(driver("a", "on_run"))).toBe("delivering");
    expect(driverActivity(driver("a", "on_break"))).toBe("on_break");
    expect(driverActivity(driver("a", "gps_stale"))).toBe("gps_stale");
    expect(driverActivity(driver("a", "unavailable", false))).toBe("off");
  });
});

describe("Queue groups", () => {
  const at = (id: string, queue: DispatchTask["queue"]) => ({ task: { id }, queue }) as unknown as DispatchTask;
  it("folds Upcoming and Active while anything needs action, unless opened or holding the selected order", () => {
    const calm = [at("p", "preparing"), at("r", "on_route")];
    expect([...foldedGroups(calm, new Set(), null)]).toEqual([]);
    const busy = [...calm, at("x", "at_risk")];
    expect([...foldedGroups(busy, new Set(), null)]).toEqual(["upcoming", "active"]);
    expect([...foldedGroups(busy, new Set(["upcoming"]), null)]).toEqual(["active"]);
    expect([...foldedGroups(busy, new Set(), "r")]).toEqual(["upcoming"]);
  });
});
