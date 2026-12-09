/*
 * What the Dispatcher Console shows, worked out from what the Dispatch API returns (apps/api/src/dispatch.ts
 * openTasks and branchDrivers). Plain functions, no React, so tests can check them
 * (vault: specs/Crumb Dispatch console layout).
 */

export type Queue = "at_risk" | "ready_unassigned" | "preparing" | "scheduled" | "assigned" | "on_route";
export type SlaState = "healthy" | "warning" | "critical" | "late";
export type Rescue = "predicted_late" | "sla_critical" | "ready_wait";

export interface DispatchTask {
  task: {
    id: string;
    deliveryState: string;
    kitchenState: string;
    predictedReadyAt: string | null;
    readyAt: string | null;
    slaTargetAt?: string | null;
    slaWarningAt?: string | null;
    slaCriticalAt?: string | null;
    codAmount: number;
    capacityUnits?: number;
    version: number;
    instructions: { floor?: string; apartment?: string; landmark?: string; callOnArrival?: boolean } | null;
    customerComingAt: string | null;
    /** Whether the order needs the customer's delivery PIN; staff never see the PIN itself. */
    pin: { needed: boolean; waived: boolean; verified: boolean; attempts: number } | null;
  };
  /** `scheduledFor`: when the customer wants it, for an order placed ahead. */
  /** `source`: where the order came from (crumb_online, phone, whatsapp, foodics…). */
  order: { id: string; externalRef: string | null; source?: string; total: number; placedAt: string; scheduledFor?: string | null };
  sla: { state: SlaState; remainingMinutes: number } | null;
  predictedDeliveryAt: string;
  readyWaitMinutes: number | null;
  rescue: Rescue | null;
  queue: Queue;
}

export type DriverStatus = "available" | "reserved" | "at_pickup" | "on_run" | "on_break" | "unavailable" | "gps_stale";

export interface DispatchDriver {
  driver: { id: string; homeBranchId: string; capacityUnits: number; vehicle?: string; codLimit?: number | null };
  name: string;
  phone: string | null;
  status: DriverStatus;
  shift: { id: string; state: "on_shift" | "on_break"; branchId: string; startedAt?: string } | null;
  run: { id: string; state: string } | null;
  location?: { lat: number; lng: number; heading: number | null; recordedAt: string } | null;
  /** Free, finished a run within the hour and not back at the branch yet (apps/api branchDrivers). */
  returning?: boolean;
}

/** An open exception at the branch (apps/api/src/dispatch-exceptions.ts branchExceptions). */
export interface DispatchException {
  id: number;
  category: string;
  severity: "information" | "warning" | "action_required" | "critical";
  state: "open" | "acknowledged" | "resolved";
  deliveryTaskId: string | null;
  driverId: string | null;
  runId?: string | null;
  details?: string | null;
  recommendedAction: string;
  openedAt: string;
  version?: number;
}

/**
 * The queue's sections, most urgent first, in three groups by the attention they need: act now, coming
 * up, already moving. Needs action and Upcoming start open: they're what a dispatcher can still change.
 */
export const GROUPS: { key: "needs_action" | "upcoming" | "active"; sections: { key: Queue; open: boolean }[] }[] = [
  {
    key: "needs_action",
    sections: [
      { key: "at_risk", open: true },
      { key: "ready_unassigned", open: true },
    ],
  },
  {
    key: "upcoming",
    sections: [
      { key: "preparing", open: true },
      // Orders placed ahead shape later demand; closed, its heading says when the next one is due.
      { key: "scheduled", open: false },
    ],
  },
  {
    key: "active",
    sections: [
      { key: "assigned", open: false },
      { key: "on_route", open: false },
    ],
  },
];

const MIN = 60_000;
const at = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : null);

/** Whole minutes until the food is ready (0 once it is), or null with no prediction. */
export function readyInMinutes(x: DispatchTask, now: Date): number | null {
  if (x.task.kitchenState === "ready" || x.task.readyAt) return 0;
  const p = at(x.task.predictedReadyAt);
  return p === null ? null : Math.max(0, Math.ceil((p - now.getTime()) / MIN));
}

const remaining = (x: DispatchTask) => x.sla?.remainingMinutes ?? Number.POSITIVE_INFINITY;

/**
 * Orders in a section, most pressing first: at risk and on the road by least SLA left, ready food by
 * longest wait, preparing by soonest ready. Ties go to the order placed first.
 */
export function sortSection(queue: Queue, rows: DispatchTask[], now: Date): DispatchTask[] {
  const placed = (x: DispatchTask) => at(x.order.placedAt) ?? 0;
  const key = (x: DispatchTask): number => {
    if (queue === "ready_unassigned") return -(x.readyWaitMinutes ?? 0);
    if (queue === "preparing") return readyInMinutes(x, now) ?? Number.POSITIVE_INFINITY;
    if (queue === "scheduled") return at(x.order.scheduledFor) ?? Number.POSITIVE_INFINITY;
    return remaining(x);
  };
  return [...rows].sort((a, b) => key(a) - key(b) || placed(a) - placed(b));
}

/**
 * Where the order sits on its way to the promised time, for the card's thin bar: `done` from order
 * to target (0 to 1, capped), and where the warning and critical marks fall on the same line.
 */
export function slaBar(x: DispatchTask, now: Date): { done: number; warning: number; critical: number } | null {
  const start = at(x.order.placedAt);
  const target = at(x.task.slaTargetAt);
  const warning = at(x.task.slaWarningAt);
  const critical = at(x.task.slaCriticalAt);
  if (start === null || target === null || warning === null || critical === null || target <= start) return null;
  const share = (t: number) => Math.min(1, Math.max(0, (t - start) / (target - start)));
  return { done: share(now.getTime()), warning: share(warning), critical: share(critical) };
}

/** A driver who can take an order now. One whose location has gone quiet still can; the console shows the warning. */
export const isFree = (d: DispatchDriver) => d.status === "available" || (d.status === "gps_stale" && d.shift?.state === "on_shift" && !d.run);

/**
 * What a driver is doing, as their map marker shows it: waiting at the branch, collecting or carrying
 * an order, or on the way back after one; or not working (break, stale GPS, off shift).
 */
export type DriverActivity = "idle" | "picking_up" | "delivering" | "returning" | "on_break" | "gps_stale" | "off";

export function driverActivity(d: DispatchDriver): DriverActivity {
  switch (d.status) {
    case "on_run":
      return "delivering";
    case "at_pickup":
    case "reserved":
      return "picking_up";
    case "on_break":
      return "on_break";
    case "gps_stale":
      return "gps_stale";
    case "unavailable":
      return "off";
    default:
      return d.returning ? "returning" : "idle";
  }
}

type GroupKey = (typeof GROUPS)[number]["key"];

/**
 * Which queue groups fold to a one-line summary (Omar, 2026-11-02): while anything needs action,
 * Upcoming and Active step back so the urgent orders fill the column. A group the dispatcher opened,
 * or the one holding the selected order, stays open.
 */
export function foldedGroups(tasks: DispatchTask[], opened: ReadonlySet<GroupKey>, selected: string | null): Set<GroupKey> {
  const urgent = GROUPS[0]!.sections.some((s) => tasks.some((x) => x.queue === s.key));
  if (!urgent) return new Set();
  const holding = tasks.find((x) => x.task.id === selected)?.queue;
  return new Set(GROUPS.filter((g) => g.key !== "needs_action" && !opened.has(g.key) && !g.sections.some((s) => s.key === holding)).map((g) => g.key));
}

/** Driver is out with orders. */
const isBusy = (d: DispatchDriver) => d.status === "on_run" || d.status === "at_pickup" || d.status === "reserved";

/** The fleet bar at the bottom of Live Dispatch: is the operation healthy right now? */
export function fleetSummary(tasks: DispatchTask[], drivers: DispatchDriver[], now: Date, runs: MapPoints["runs"] = []) {
  const onShift = drivers.filter((d) => d.shift);
  const withSla = tasks.filter((x) => x.sla);
  const committed = tasks.filter((x) => x.queue === "assigned" || x.queue === "on_route" || x.task.deliveryState !== "planning");
  const carried = committed.reduce((n, x) => n + (x.task.capacityUnits ?? 1), 0);
  const room = onShift.reduce((n, d) => n + d.driver.capacityUnits, 0);
  return {
    drivers: onShift.length,
    available: onShift.filter(isFree).length,
    busy: onShift.filter(isBusy).length,
    /** Runs given to a driver (locked) or under way; drafts are still Crumb's plan. */
    activeRuns: runs.filter((r) => r.state !== "draft").length,
    onBreak: onShift.filter((d) => d.status === "on_break").length,
    /** Orders in play now; scheduled ones not yet due wait apart. */
    active: tasks.filter((x) => x.queue !== "scheduled").length,
    atRisk: tasks.filter((x) => x.queue === "at_risk").length,
    /** Orders not yet picked up whose food is ready now or predicted within 15 minutes. */
    readySoon: tasks.filter((x) => x.task.deliveryState === "planning" && (readyInMinutes(x, now) ?? Number.POSITIVE_INFINITY) <= 15).length,
    /** Share of open orders still on time (null with no SLA to judge). */
    onTime: withSla.length ? Math.round((100 * withSla.filter((x) => x.sla!.state !== "late").length) / withSla.length) : null,
    /** Capacity units carried or committed, against what drivers on shift can carry (null with nobody on shift). */
    load: room ? Math.round((100 * carried) / room) : null,
  };
}

/**
 * Why the map shows no drivers, which mean different things on shift: nobody set up, nobody clocked
 * in, or drivers on shift whose phones haven't sent a location yet. Null once a driver is on the map.
 */
export function mapDriverState(drivers: DispatchDriver[]): "no_drivers" | "none_on_shift" | "waiting_for_location" | null {
  if (!drivers.length) return "no_drivers";
  const onShift = drivers.filter((d) => d.shift);
  if (!onShift.length) return "none_on_shift";
  return onShift.some((d) => d.location) ? null : "waiting_for_location";
}

/** Two letters for a driver's map marker: first and last name, or the first two letters of one name. */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "?";
  const letters = words.length > 1 ? [words[0]![0], words[words.length - 1]![0]] : [...words[0]!].slice(0, 2);
  return letters.join("").toLocaleUpperCase();
}

export interface PlotPoint {
  id: string;
  lat: number;
  lng: number;
}

/**
 * Places points on a square plot, north up, with a margin, keeping distances in proportion (one
 * degree of longitude is shorter than one of latitude away from the equator). Answers x and y in
 * percent from the left and top. A single point sits in the middle.
 */
export function plot(points: PlotPoint[], margin = 10): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  if (!points.length) return out;
  const midLat = points.reduce((n, p) => n + p.lat, 0) / points.length;
  const squeeze = Math.cos((midLat * Math.PI) / 180);
  const xs = points.map((p) => p.lng * squeeze);
  const ys = points.map((p) => p.lat);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const span = Math.max(maxX - minX, maxY - minY);
  const inner = 100 - 2 * margin;
  points.forEach((p, i) => {
    if (span === 0) return out.set(p.id, { x: 50, y: 50 });
    // Centre the shorter side so the plot doesn't stretch.
    const x = margin + ((xs[i]! - minX + (span - (maxX - minX)) / 2) / span) * inner;
    const y = margin + ((maxY - ys[i]! + (span - (maxY - minY)) / 2) / span) * inner;
    out.set(p.id, { x, y });
  });
  return out;
}

/** The highest severity among the branch's open exceptions, for the alert button. */
export function alertLevel(exceptions: DispatchException[]): "none" | "warning" | "critical" {
  const open = exceptions.filter((e) => e.state !== "resolved");
  if (open.some((e) => e.severity === "critical" || e.severity === "action_required")) return "critical";
  return open.length ? "warning" : "none";
}

/** What the map draws besides drivers (GET /dispatch/branches/:id/map/points, apps/api/src/dispatch-map.ts). */
export interface MapPoints {
  branches: { id: string; point: { lat: number; lng: number } }[];
  tasks: { id: string; point: { lat: number; lng: number } }[];
  runs: { id: string; driverId: string; state: "draft" | "locked" | "active"; stops: { kind: "pickup" | "dropoff"; id: string; done: boolean }[] }[];
}

/** Drop-offs still ahead of a driver on runs they've been given (locked or active), for the "•2" on their marker. */
export const carrying = (points: MapPoints, driverId: string) =>
  points.runs.filter((r) => r.driverId === driverId && r.state !== "draft").reduce((n, r) => n + r.stops.filter((s) => s.kind === "dropoff" && !s.done).length, 0);

/** What Live Details shows, kept in the address (?order=, ?driver= or ?run=). */
export type Selection = { kind: "order" | "driver" | "run"; id: string } | null;

export interface MapFocus {
  drivers: Set<string>;
  tasks: Set<string>;
  branches: Set<string>;
  runs: Set<string>;
}

/**
 * What stays bright on the map for a selection; the rest fades. An order brings its branch, the run
 * carrying it and that run's driver; a driver brings their runs, those runs' stops and their home
 * branch; a run brings its driver and stops. Null with nothing selected: everything shows normally.
 */
export function mapFocus(selection: Selection, points: MapPoints, drivers: DispatchDriver[], branchId: string): MapFocus | null {
  if (!selection) return null;
  const f: MapFocus = { drivers: new Set(), tasks: new Set(), branches: new Set(), runs: new Set() };
  const addRun = (r: MapPoints["runs"][number]) => {
    f.runs.add(r.id);
    f.drivers.add(r.driverId);
    for (const s of r.stops) (s.kind === "pickup" ? f.branches : f.tasks).add(s.id);
  };
  if (selection.kind === "order") {
    f.tasks.add(selection.id);
    f.branches.add(branchId);
    points.runs.filter((r) => r.stops.some((s) => s.kind === "dropoff" && s.id === selection.id)).forEach(addRun);
  } else if (selection.kind === "run") {
    points.runs.filter((r) => r.id === selection.id).forEach(addRun);
  } else {
    f.drivers.add(selection.id);
    const home = drivers.find((d) => d.driver.id === selection.id)?.driver.homeBranchId;
    if (home) f.branches.add(home);
    points.runs.filter((r) => r.driverId === selection.id).forEach(addRun);
  }
  return f;
}

/** When the next scheduled order not yet due is wanted (the Scheduled heading's "Next 20:30"), or null. */
export function nextScheduled(tasks: DispatchTask[]): string | null {
  const due = tasks.filter((x) => x.queue === "scheduled" && x.order.scheduledFor).map((x) => x.order.scheduledFor!);
  return due.length ? due.reduce((a, b) => (at(a)! <= at(b)! ? a : b)) : null;
}

/** What a new branch still needs before dispatching works (GET /dispatch/branches/:id/setup, apps/api/src/dispatch-setup.ts). */
export interface BranchSetup {
  location: boolean;
  orders: boolean;
  drivers: boolean;
}

export const SETUP_STEPS = ["location", "orders", "drivers"] as const;

/**
 * The checklist as it stands now: what the server said when the console opened, brought up to date by
 * the live data, so adding the first driver or the first order arriving ticks it off without a reload.
 * Null when there's nothing left to do, or the server couldn't say: the checklist only shows when it helps.
 */
export function setupLeft(setup: BranchSetup | null, tasks: DispatchTask[], drivers: DispatchDriver[]): BranchSetup | null {
  if (!setup) return null;
  const now = { location: setup.location, orders: setup.orders || tasks.length > 0, drivers: setup.drivers || drivers.length > 0 };
  return SETUP_STEPS.every((k) => now[k]) ? null : now;
}
