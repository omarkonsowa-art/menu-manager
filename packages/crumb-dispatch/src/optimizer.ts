/**
 * Crumb Dispatch's deterministic optimizer (vault: specs/Crumb Dispatch PRD, sections 19-25, 56,
 * 67, 69, 70). Pure functions: the API loads drivers, tasks and settings, these rank drivers,
 * sequence stops and find two-order batches. Same input, same answer; no AI in the decision.
 *
 * Travel is a straight-line estimate until a maps provider is chosen: distance × a road factor at
 * a city speed per vehicle. Good enough to compare options; not a promise to the customer.
 */

export interface Point {
  lat: number;
  lng: number;
}

export type Vehicle = "motorbike" | "car" | "bicycle" | "on_foot";

/** City speeds in km/h, before the road factor. */
export const VEHICLE_KMH: Record<Vehicle, number> = { motorbike: 25, car: 22, bicycle: 12, on_foot: 5 };
/** Roads are longer than a straight line. */
export const ROAD_FACTOR = 1.35;
/** Minutes spent at a stop: collecting at the branch, handing over at the door. */
export const PICKUP_MINUTES = 2;
export const DROPOFF_MINUTES = 3;

const MINUTE = 60_000;

export function distanceKm(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

export const travelMinutes = (a: Point, b: Point, vehicle: Vehicle = "motorbike"): number => ((distanceKm(a, b) * ROAD_FACTOR) / VEHICLE_KMH[vehicle]) * 60;

/**
 * Minutes from a to b. Every function here takes one so a maps provider's travel matrix can be
 * plugged in later; the default is the straight-line estimate above.
 */
export type TravelFn = (a: Point, b: Point, vehicle: Vehicle) => number;

/** One delivery task as the optimizer sees it. */
export interface PlanTask {
  id: string;
  branchId: string;
  pickup: Point;
  dropoff: Point;
  /** When the food is (or is expected to be) ready. */
  readyAt: Date;
  /** When it should be at the customer (the SLA target). */
  dueAt: Date;
  capacityUnits: number;
  codAmount: number;
  /** Already with the driver: only its drop-off is left. */
  pickedUp?: boolean;
}

export type PlanStop = { kind: "pickup"; branchId: string; point: Point } | { kind: "dropoff"; taskId: string; point: Point };

export interface Simulation {
  stops: (PlanStop & { arriveAt: Date; departAt: Date })[];
  /** Minutes on the road, not counting waits and handovers. */
  drivingMinutes: number;
  /** Minutes the driver waits at branches for food. */
  driverWaitMinutes: number;
  finishAt: Date;
  tasks: Record<string, { deliveredAt: Date; marginMinutes: number; holdMinutes: number }>;
}

/** Drives the stops in order from a start point and time: where the driver is, and when. */
export function simulate(start: Point, startAt: Date, stops: PlanStop[], tasks: PlanTask[], vehicle: Vehicle = "motorbike", travel: TravelFn = travelMinutes): Simulation {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  let at = start;
  let clock = startAt.getTime();
  let driving = 0;
  let wait = 0;
  const pickedAt = new Map<string, number>();
  const out: Simulation["stops"] = [];
  const result: Simulation["tasks"] = {};
  for (const stop of stops) {
    const leg = travel(at, stop.point, vehicle);
    driving += leg;
    const arrive = clock + leg * MINUTE;
    let depart: number;
    if (stop.kind === "pickup") {
      const here = tasks.filter((t) => t.branchId === stop.branchId && !t.pickedUp);
      const ready = Math.max(arrive, ...here.map((t) => t.readyAt.getTime()));
      wait += (ready - arrive) / MINUTE;
      depart = ready + PICKUP_MINUTES * MINUTE;
      for (const t of here) pickedAt.set(t.id, ready);
    } else {
      const t = byId.get(stop.taskId)!;
      const handedAt = arrive + DROPOFF_MINUTES * MINUTE;
      const left = t.pickedUp ? null : pickedAt.get(t.id);
      result[t.id] = {
        deliveredAt: new Date(handedAt),
        marginMinutes: (t.dueAt.getTime() - handedAt) / MINUTE,
        // How long ready food waits before it leaves the branch (food quality).
        holdMinutes: left == null ? 0 : Math.max(0, (left - t.readyAt.getTime()) / MINUTE),
      };
      depart = handedAt;
    }
    out.push({ ...stop, arriveAt: new Date(arrive), departAt: new Date(depart) });
    at = stop.point;
    clock = depart;
  }
  return { stops: out, drivingMinutes: driving, driverWaitMinutes: wait, finishAt: new Date(clock), tasks: result };
}

/** What a plan costs: lateness dominates, then customer wait from ready to door, then road time. */
export function planCost(sim: Simulation, tasks: PlanTask[]): number {
  let cost = sim.drivingMinutes;
  for (const t of tasks) {
    const r = sim.tasks[t.id]!;
    cost += 10 * Math.max(0, -r.marginMinutes) + (r.deliveredAt.getTime() - t.readyAt.getTime()) / MINUTE + 0.5 * r.holdMinutes;
  }
  return cost;
}

const stopKey = (s: PlanStop) => (s.kind === "pickup" ? `p:${s.branchId}` : `d:${s.taskId}`);

/** One pickup per branch with food still to collect, and a drop-off per task. */
export function stopsFor(tasks: PlanTask[]): PlanStop[] {
  const pickups = new Map<string, Point>();
  for (const t of tasks) if (!t.pickedUp && !pickups.has(t.branchId)) pickups.set(t.branchId, t.pickup);
  return [...[...pickups].map(([branchId, point]) => ({ kind: "pickup" as const, branchId, point })), ...tasks.map((t) => ({ kind: "dropoff" as const, taskId: t.id, point: t.dropoff }))];
}

/** Up to this many stops every valid order is tried; beyond it, cheapest insertion. */
const EXACT_STOPS = 7;

/**
 * The best stop order for these tasks from where the driver is: each branch's pickup before its
 * drop-offs. Ties keep the earlier order found, so the answer is stable.
 */
export function sequenceStops(start: Point, startAt: Date, tasks: PlanTask[], vehicle: Vehicle = "motorbike", travel: TravelFn = travelMinutes): { stops: PlanStop[]; simulation: Simulation; cost: number } {
  const all = stopsFor(tasks);
  const branchOf = new Map(tasks.map((t) => [t.id, t.branchId]));
  const needsPickup = new Set(tasks.filter((t) => !t.pickedUp).map((t) => t.id));
  const allowed = (s: PlanStop, done: Set<string>) => s.kind === "pickup" || !needsPickup.has(s.taskId) || done.has(`p:${branchOf.get(s.taskId)}`);
  const evaluate = (stops: PlanStop[]) => {
    const simulation = simulate(start, startAt, stops, tasks, vehicle, travel);
    return { stops, simulation, cost: planCost(simulation, tasks) };
  };

  if (all.length <= EXACT_STOPS) {
    let best: ReturnType<typeof evaluate> | null = null;
    const walk = (path: PlanStop[], done: Set<string>) => {
      if (path.length === all.length) {
        const e = evaluate(path);
        if (!best || e.cost < best.cost - 1e-9) best = e;
        return;
      }
      for (const s of all) {
        const k = stopKey(s);
        if (done.has(k) || !allowed(s, done)) continue;
        done.add(k);
        walk([...path, s], done);
        done.delete(k);
      }
    };
    walk([], new Set());
    return best!;
  }

  // Cheapest insertion, one task at a time in ready order.
  let route: PlanStop[] = [];
  const placed: PlanTask[] = [];
  for (const t of [...tasks].sort((a, b) => a.readyAt.getTime() - b.readyAt.getTime() || a.id.localeCompare(b.id))) {
    placed.push(t);
    const drop: PlanStop = { kind: "dropoff", taskId: t.id, point: t.dropoff };
    const pick: PlanStop | null = !t.pickedUp && !route.some((s) => s.kind === "pickup" && s.branchId === t.branchId) ? { kind: "pickup", branchId: t.branchId, point: t.pickup } : null;
    let best: { stops: PlanStop[]; cost: number } | null = null;
    for (let i = 0; i <= route.length; i++) {
      const withPick = pick ? [...route.slice(0, i), pick, ...route.slice(i)] : route;
      const from = pick ? i + 1 : t.pickedUp ? 0 : withPick.findIndex((s) => s.kind === "pickup" && s.branchId === t.branchId) + 1;
      for (let j = from; j <= withPick.length; j++) {
        const stops = [...withPick.slice(0, j), drop, ...withPick.slice(j)];
        const cost = planCost(simulate(start, startAt, stops, placed, vehicle, travel), placed);
        if (!best || cost < best.cost - 1e-9) best = { stops, cost };
      }
      if (!pick) break;
    }
    route = best!.stops;
  }
  return evaluate(route);
}

// ---------------------------------------------------------------- driver recommendations

export interface PlanDriver {
  id: string;
  vehicle: Vehicle;
  capacityUnits: number;
  /** Most cash the driver may carry, minor units. Null: no limit. */
  codLimit: number | null;
  /** Cash the driver already holds or will collect on runs that aren't editable any more. */
  cashCommitted: number;
  /** Where and when the driver is free to start: now at their GPS point, or after the current run. */
  from: Point;
  freeAt: Date;
  /** Tasks on the driver's run that can still change (draft or locked), if any. New tasks join it. */
  run: { id: string; locked: boolean; tasks: PlanTask[] } | null;
  /** A soft reason this driver is a worse choice, e.g. a protected-driver warning. Not a hard stop. */
  warning?: string | null;
}

export interface BatchRules {
  /** Most orders one run should carry (operational batch max). */
  maxOrders: number;
  /** Longest ready food may wait at the branch for the other order (minutes). */
  maxReadyHoldMinutes: number;
  /** Most a customer's delivery may slip because of the batch (minutes). */
  maxDetourMinutes: number;
  /** Most the batch may add to the longer solo trip, in percent. */
  maxDetourPercent: number;
}

export type Factor =
  | { code: "healthy_sla"; minutes: number }
  | { code: "at_branch_on_time"; minutes: number }
  | { code: "joins_run"; runId: string }
  | { code: "saves_fleet_time"; minutes: number }
  | { code: "sla_risk"; minutes: number }
  | { code: "driver_waits"; minutes: number }
  | { code: "food_waits"; minutes: number }
  | { code: "delays_other_orders"; minutes: number }
  | { code: "changes_locked_run"; runId: string }
  | { code: "warning"; text: string };

export interface Candidate {
  driverId: string;
  /** Join this run, or start a new one. */
  runId: string | null;
  /** Task ids in drop-off order, ready to send as a new run or as the run's new order. */
  taskIds: string[];
  stops: PlanStop[];
  deliveredAt: Date;
  marginMinutes: number;
  /** Minutes the driver needs to reach the branch from where they are. */
  approachMinutes: number;
  /** Extra road minutes compared with the driver's plan without this order. */
  addedDrivingMinutes: number;
  /** Largest slip, in minutes, for orders already on the run. */
  otherDelayMinutes: number;
  score: number;
  positives: Factor[];
  tradeoffs: Factor[];
}

/** Why a driver isn't offered. The API adds the ones it knows before planning (shift, GPS). */
export type ExclusionReason = "unavailable" | "on_break" | "gps_stale" | "not_authorized" | "over_capacity" | "over_cash_limit" | "batch_full" | "batch_rules";
export interface Exclusion {
  driverId: string;
  reason: ExclusionReason;
}

/** Cost of changing a run the driver already knows about (plan stability, section 69). */
const LOCKED_CHANGE_COST = 3;

const round = (n: number) => Math.round(n * 10) / 10;

/** Whether adding to a run keeps food fresh and customers on their way (section 25). */
function batchOk(sim: Simulation, solo: Map<string, Date>, tasks: PlanTask[], rules: BatchRules, soloDriving: number): boolean {
  if (tasks.length < 2) return true;
  for (const t of tasks) {
    const r = sim.tasks[t.id]!;
    if (r.holdMinutes > rules.maxReadyHoldMinutes + 1e-9) return false;
    const before = solo.get(t.id);
    if (before && (r.deliveredAt.getTime() - before.getTime()) / MINUTE > rules.maxDetourMinutes + 1e-9) return false;
  }
  return sim.drivingMinutes <= soloDriving * (1 + rules.maxDetourPercent / 100) + 1e-9;
}

/**
 * Ranks the drivers who could take a task, best first, and says why each one was left out.
 * Hard constraints (section 70) exclude; everything else is a cost.
 */
export function recommendDrivers(task: PlanTask, drivers: PlanDriver[], authorized: Set<string>, rules: BatchRules, travel: TravelFn = travelMinutes): { candidates: Candidate[]; excluded: Exclusion[] } {
  const candidates: Candidate[] = [];
  const excluded: Exclusion[] = [];
  for (const d of [...drivers].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!authorized.has(d.id)) {
      excluded.push({ driverId: d.id, reason: "not_authorized" });
      continue;
    }
    const existing = d.run?.tasks ?? [];
    const tasks = [...existing, task];
    if (tasks.reduce((n, t) => n + t.capacityUnits, 0) > d.capacityUnits) {
      excluded.push({ driverId: d.id, reason: "over_capacity" });
      continue;
    }
    if (d.codLimit != null && d.cashCommitted + tasks.reduce((n, t) => n + t.codAmount, 0) > d.codLimit) {
      excluded.push({ driverId: d.id, reason: "over_cash_limit" });
      continue;
    }
    if (tasks.length > rules.maxOrders) {
      excluded.push({ driverId: d.id, reason: "batch_full" });
      continue;
    }

    const plan = sequenceStops(d.from, d.freeAt, tasks, d.vehicle, travel);
    const before = existing.length ? sequenceStops(d.from, d.freeAt, existing, d.vehicle, travel) : null;
    const soloFor = new Map<string, Date>(existing.map((t) => [t.id, before!.simulation.tasks[t.id]!.deliveredAt]));
    const own = sequenceStops(d.from, d.freeAt, [task], d.vehicle, travel);
    soloFor.set(task.id, own.simulation.tasks[task.id]!.deliveredAt);
    if (existing.length && !batchOk(plan.simulation, soloFor, tasks, rules, Math.max(before!.simulation.drivingMinutes, own.simulation.drivingMinutes))) {
      excluded.push({ driverId: d.id, reason: "batch_rules" });
      continue;
    }

    const mine = plan.simulation.tasks[task.id]!;
    const approach = task.pickedUp ? 0 : travel(d.from, task.pickup, d.vehicle);
    const otherDelay = Math.max(0, ...existing.map((t) => (plan.simulation.tasks[t.id]!.deliveredAt.getTime() - soloFor.get(t.id)!.getTime()) / MINUTE));
    const added = plan.simulation.drivingMinutes - (before?.simulation.drivingMinutes ?? 0);

    const positives: Factor[] = [];
    const tradeoffs: Factor[] = [];
    if (mine.marginMinutes >= 0) positives.push({ code: "healthy_sla", minutes: round(mine.marginMinutes) });
    else tradeoffs.push({ code: "sla_risk", minutes: round(-mine.marginMinutes) });
    const pickupStop = plan.simulation.stops.find((s) => s.kind === "pickup" && s.branchId === task.branchId);
    if (pickupStop) {
      const early = (task.readyAt.getTime() - pickupStop.arriveAt.getTime()) / MINUTE;
      if (early >= 0 && early <= 5) positives.push({ code: "at_branch_on_time", minutes: round(early) });
      else if (early > 5) tradeoffs.push({ code: "driver_waits", minutes: round(early) });
    }
    if (mine.holdMinutes > 0.5) tradeoffs.push({ code: "food_waits", minutes: round(mine.holdMinutes) });
    if (d.run && existing.length) {
      positives.push({ code: "joins_run", runId: d.run.id });
      const saved = own.simulation.drivingMinutes - added;
      if (saved > 0.5) positives.push({ code: "saves_fleet_time", minutes: round(saved) });
      if (d.run.locked) tradeoffs.push({ code: "changes_locked_run", runId: d.run.id });
    }
    if (otherDelay > 0.5) tradeoffs.push({ code: "delays_other_orders", minutes: round(otherDelay) });
    if (d.warning) tradeoffs.push({ code: "warning", text: d.warning });

    const score =
      10 * Math.max(0, -mine.marginMinutes) +
      (mine.deliveredAt.getTime() - task.readyAt.getTime()) / MINUTE +
      0.5 * mine.holdMinutes +
      2 * otherDelay +
      0.5 * added +
      (d.run?.locked && existing.length ? LOCKED_CHANGE_COST : 0) +
      (d.warning ? 5 : 0);

    candidates.push({
      driverId: d.id,
      runId: existing.length ? d.run!.id : null,
      taskIds: plan.stops.flatMap((s) => (s.kind === "dropoff" ? [s.taskId] : [])),
      stops: plan.stops,
      deliveredAt: mine.deliveredAt,
      marginMinutes: round(mine.marginMinutes),
      approachMinutes: round(approach),
      addedDrivingMinutes: round(added),
      otherDelayMinutes: round(otherDelay),
      score: round(score),
      positives,
      tradeoffs,
    });
  }
  candidates.sort((a, b) => a.score - b.score || a.driverId.localeCompare(b.driverId));
  return { candidates, excluded };
}

// ---------------------------------------------------------------- two-order batches

export interface BatchProposal {
  taskIds: [string, string];
  driverId: string;
  stops: PlanStop[];
  /** Road minutes for the combined run, and for the two orders as separate runs. */
  combinedMinutes: number;
  separateMinutes: number;
  savingMinutes: number;
  /** Minutes each customer's delivery slips compared with going alone. */
  delayMinutes: Record<string, number>;
  marginMinutes: Record<string, number>;
  holdMinutes: Record<string, number>;
}

/**
 * Pairs of waiting orders worth sending together, best saving first (sections 24, 25, 89). Each
 * pair is planned for the free driver who serves it best; a pair is only offered when it passes
 * the batch rules and the driver's capacity and cash limit.
 */
export function batchCandidates(tasks: PlanTask[], drivers: PlanDriver[], rules: BatchRules, limit = 20, travel: TravelFn = travelMinutes): BatchProposal[] {
  if (rules.maxOrders < 2) return [];
  const free = [...drivers].filter((d) => !d.run || !d.run.tasks.length).sort((a, b) => a.id.localeCompare(b.id));
  const sorted = [...tasks].sort((a, b) => a.id.localeCompare(b.id));
  const out: BatchProposal[] = [];
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length; j++) {
      const pair = [sorted[i]!, sorted[j]!];
      let best: (BatchProposal & { cost: number }) | null = null;
      for (const d of free) {
        if (pair.reduce((n, t) => n + t.capacityUnits, 0) > d.capacityUnits) continue;
        if (d.codLimit != null && d.cashCommitted + pair.reduce((n, t) => n + t.codAmount, 0) > d.codLimit) continue;
        const plan = sequenceStops(d.from, d.freeAt, pair, d.vehicle, travel);
        const solos = pair.map((t) => sequenceStops(d.from, d.freeAt, [t], d.vehicle, travel));
        const soloAt = new Map(pair.map((t, k) => [t.id, solos[k]!.simulation.tasks[t.id]!.deliveredAt]));
        if (!batchOk(plan.simulation, soloAt, pair, rules, Math.max(...solos.map((s) => s.simulation.drivingMinutes)))) continue;
        // Separate runs: each order from its branch to its customer, plus one approach each.
        const separate = solos.reduce((n, s) => n + s.simulation.drivingMinutes, 0);
        const cost = plan.cost + (d.warning ? 5 : 0);
        if (best && cost >= best.cost - 1e-9) continue;
        best = {
          cost,
          taskIds: [pair[0]!.id, pair[1]!.id],
          driverId: d.id,
          stops: plan.stops,
          combinedMinutes: round(plan.simulation.drivingMinutes),
          separateMinutes: round(separate),
          savingMinutes: round(separate - plan.simulation.drivingMinutes),
          delayMinutes: Object.fromEntries(pair.map((t) => [t.id, round(Math.max(0, (plan.simulation.tasks[t.id]!.deliveredAt.getTime() - soloAt.get(t.id)!.getTime()) / MINUTE))])),
          marginMinutes: Object.fromEntries(pair.map((t) => [t.id, round(plan.simulation.tasks[t.id]!.marginMinutes)])),
          holdMinutes: Object.fromEntries(pair.map((t) => [t.id, round(plan.simulation.tasks[t.id]!.holdMinutes)])),
        };
      }
      if (best && best.savingMinutes > 0) {
        const { cost, ...proposal } = best;
        void cost;
        out.push(proposal);
      }
    }
  }
  out.sort((a, b) => b.savingMinutes - a.savingMinutes || a.taskIds.join().localeCompare(b.taskIds.join()));
  return out.slice(0, limit);
}
