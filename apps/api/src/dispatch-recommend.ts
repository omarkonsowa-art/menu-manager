import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { batchCandidates, isTerminal, DELIVERY, recommendDrivers, sequenceStops, simulate, type BatchRules, type Exclusion, type PlanDriver, type PlanStop, type DispatchSettings, type PlanTask, type Point, type Vehicle } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { branchDrivers } from "./dispatch";
import { codExposure } from "./dispatch-cod";
import { protectionWarning, settingValues } from "./dispatch-fleet";
import { dropoffPoint } from "./dispatch-track";

const { coreBranchLocations, coreLocations, coreOrders, coreAddresses, dispatchDeliveryTasks, dispatchRuns, dispatchStops, dispatchAssignments, dispatchShifts, dispatchDriverLocations, dispatchDrivers } = schema;

/*
 * Crumb Dispatch recommendations (PRD sections 19-25, 67): loads the live picture, hands it to the
 * deterministic optimizer in @crumb/dispatch and returns ranked options. Nothing is written: the
 * dispatcher accepts an option through the existing run routes, which plan it as soft assignments.
 */

const fail = (status: 400 | 404 | 409, message: string) => Object.assign(new Error(message), { status });
const MINUTE = 60_000;

type TaskRow = typeof dispatchDeliveryTasks.$inferSelect;

/**
 * When the food is ready and when it's due: the kitchen's time, else the predicted time and SLA
 * target the task got when it arrived. Older tasks without them fall back to the branch settings.
 */
function timing(task: TaskRow, placedAt: Date, now: Date, s: DispatchSettings) {
  const readyAt = task.readyAt ?? (task.kitchenState === "ready" || task.kitchenState === "handed_off" ? now : (task.predictedReadyAt ?? new Date(placedAt.getTime() + s["dispatch.prep_minutes"] * MINUTE)));
  return { readyAt, dueAt: task.slaTargetAt ?? new Date(placedAt.getTime() + s["dispatch.sla_target_minutes"] * MINUTE) };
}

async function rules(db: Db, organizationId: string, branchId: string): Promise<BatchRules & { externalOnly: boolean }> {
  const s = await settingValues(db, organizationId, branchId);
  return {
    maxOrders: s["dispatch.batch_max"],
    maxReadyHoldMinutes: s["dispatch.batch_max_ready_hold_minutes"],
    maxDetourMinutes: s["dispatch.batch_max_detour_minutes"],
    maxDetourPercent: s["dispatch.batch_max_detour_percent"],
    externalOnly: s["dispatch.fleet_mode"] === "external",
  };
}

/** Where each branch is, from its Core location. Branches without coordinates are left out. */
export async function branchPoints(db: Db, branchIds: string[]): Promise<Map<string, Point>> {
  if (!branchIds.length) return new Map();
  const rows = await db
    .select({ branchId: coreBranchLocations.branchId, lat: coreLocations.lat, lng: coreLocations.lng })
    .from(coreBranchLocations)
    .innerJoin(coreLocations, eq(coreLocations.id, coreBranchLocations.locationId))
    .where(inArray(coreBranchLocations.branchId, [...new Set(branchIds)]));
  return new Map(rows.filter((r) => r.lat != null && r.lng != null).map((r) => [r.branchId, { lat: r.lat!, lng: r.lng! }]));
}

/** Delivery tasks as the optimizer sees them, and the ids it can't plan (no branch or customer coordinates). */
async function planTasks(db: Db, organizationId: string, tasks: TaskRow[], now: Date): Promise<{ plan: PlanTask[]; unplaced: string[] }> {
  if (!tasks.length) return { plan: [], unplaced: [] };
  const orders = await db
    .select({ id: coreOrders.id, placedAt: coreOrders.placedAt, lat: coreAddresses.lat, lng: coreAddresses.lng })
    .from(coreOrders)
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(inArray(coreOrders.id, tasks.map((t) => t.orderId)));
  const points = await branchPoints(db, tasks.map((t) => t.branchId));
  const settings = new Map<string, DispatchSettings>();
  for (const b of new Set(tasks.map((t) => t.branchId))) settings.set(b, await settingValues(db, organizationId, b));
  const plan: PlanTask[] = [];
  const unplaced: string[] = [];
  for (const t of tasks) {
    const o = orders.find((x) => x.id === t.orderId);
    const pickup = points.get(t.branchId);
    // The customer's corrected point (tracking page) wins over the address's own.
    const dropoff = o ? dropoffPoint(t, o) : null;
    if (!o || !dropoff || !pickup) {
      unplaced.push(t.id);
      continue;
    }
    plan.push({ id: t.id, branchId: t.branchId, pickup, dropoff, ...timing(t, o.placedAt, now, settings.get(t.branchId)!), capacityUnits: t.capacityUnits, codAmount: t.codAmount, pickedUp: t.deliveryState === "picked_up" || t.deliveryState === "at_customer" });
  }
  return { plan, unplaced };
}

/** The tasks still live on a run, in stop order. */
async function liveRunTasks(db: Db, runId: string): Promise<TaskRow[]> {
  const rows = await db
    .select({ task: dispatchDeliveryTasks })
    .from(dispatchAssignments)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
    .innerJoin(dispatchStops, and(eq(dispatchStops.runId, runId), eq(dispatchStops.deliveryTaskId, dispatchAssignments.deliveryTaskId)))
    .where(and(eq(dispatchAssignments.runId, runId), inArray(dispatchAssignments.state, ["proposed", "soft", "locked", "active"])))
    .orderBy(asc(dispatchStops.sequence));
  return rows.map((r) => r.task).filter((t) => !isTerminal(DELIVERY, t.deliveryState));
}

/** The run's remaining stops in their current order. */
async function remainingStops(db: Db, runId: string, tasks: PlanTask[]): Promise<PlanStop[]> {
  const stops = await db.select().from(dispatchStops).where(eq(dispatchStops.runId, runId)).orderBy(asc(dispatchStops.sequence));
  const out: PlanStop[] = [];
  for (const s of stops) {
    if (s.kind === "dropoff") {
      const t = tasks.find((x) => x.id === s.deliveryTaskId);
      if (t) out.push({ kind: "dropoff", taskId: t.id, point: t.dropoff });
    } else {
      const t = tasks.find((x) => x.branchId === s.branchId && !x.pickedUp);
      if (t) out.push({ kind: "pickup", branchId: t.branchId, point: t.pickup });
    }
  }
  return out;
}

type DriverRow = Awaited<ReturnType<typeof branchDrivers>>[number];

/**
 * The drivers who may serve a branch, as the optimizer sees them, and the ones who can't take work
 * now (off shift, on break, no fresh GPS). Busy drivers start where and when their active run ends.
 */
async function planDrivers(db: Db, organizationId: string, branchId: string, now: Date): Promise<{ drivers: PlanDriver[]; excluded: Exclusion[]; rows: DriverRow[] }> {
  const rows = await branchDrivers(db, organizationId, branchId, now);
  const drivers: PlanDriver[] = [];
  const excluded: Exclusion[] = [];
  for (const row of rows) {
    if (row.status === "unavailable" || row.status === "on_break" || row.status === "gps_stale" || !row.location) {
      excluded.push({ driverId: row.driver.id, reason: row.status === "on_break" ? "on_break" : row.status === "unavailable" ? "unavailable" : "gps_stale" });
      continue;
    }
    const vehicle = row.driver.vehicle as Vehicle;
    let from: Point = { lat: row.location.lat, lng: row.location.lng };
    let freeAt = now;
    const runs = await db.select().from(dispatchRuns).where(and(eq(dispatchRuns.driverId, row.driver.id), inArray(dispatchRuns.state, ["draft", "locked", "active"]))).orderBy(asc(dispatchRuns.createdAt));
    const active = runs.find((r) => r.state === "active");
    const editable = runs.find((r) => r.state === "locked") ?? runs.find((r) => r.state === "draft") ?? null;
    const activeTasks = active ? await liveRunTasks(db, active.id) : [];
    if (active) {
      const { plan } = await planTasks(db, organizationId, activeTasks, now);
      const stops = await remainingStops(db, active.id, plan);
      if (stops.length) {
        const sim = simulate(from, now, stops, plan, vehicle);
        from = stops[stops.length - 1]!.point;
        freeAt = sim.finishAt;
      }
    }
    const editableRows = editable ? await liveRunTasks(db, editable.id) : [];
    const editableTasks = (await planTasks(db, organizationId, editableRows, now)).plan;
    // Exposure counts locked runs' cash; the optimizer adds the editable run's own tasks itself.
    const { exposure } = await codExposure(db, organizationId, row.driver.id);
    const onEditable = editable?.state === "locked" ? editableRows.reduce((n, t) => n + t.codAmount, 0) : 0;
    drivers.push({
      id: row.driver.id,
      vehicle,
      capacityUnits: row.driver.capacityUnits,
      codLimit: row.driver.codLimit,
      cashCommitted: exposure - onEditable,
      from,
      freeAt,
      run: editable ? { id: editable.id, locked: editable.state === "locked", tasks: editableTasks } : null,
      warning: await protectionWarning(db, organizationId, row.driver, [branchId]),
    });
  }
  return { drivers, excluded, rows };
}

const named = (rows: DriverRow[]) => (id: string) => rows.find((r) => r.driver.id === id)?.name ?? null;

/** Ranked drivers for one waiting order, best first, with why each was recommended or left out. */
export async function recommendForTask(db: Db, organizationId: string, taskId: string, now = new Date()) {
  const [task] = await db.select().from(dispatchDeliveryTasks).where(and(eq(dispatchDeliveryTasks.id, taskId), eq(dispatchDeliveryTasks.organizationId, organizationId)));
  if (!task) throw fail(404, "Delivery task not found");
  if (task.deliveryState !== "planning") throw fail(409, `Order ${task.orderId} is already ${task.deliveryState}`);
  const [planned] = await db.select({ runId: dispatchAssignments.runId }).from(dispatchAssignments).where(and(eq(dispatchAssignments.deliveryTaskId, taskId), inArray(dispatchAssignments.state, ["proposed", "soft", "locked", "active"])));
  if (planned) throw fail(409, `Order ${task.orderId} is already planned on run ${planned.runId}`);
  const r = await rules(db, organizationId, task.branchId);
  if (r.externalOnly) return { taskId, externalOnly: true, candidates: [], excluded: [] };
  const { plan } = await planTasks(db, organizationId, [task], now);
  if (!plan.length) throw fail(409, "This order has no customer or branch coordinates, so Crumb can't plan it");
  const { drivers, excluded, rows } = await planDrivers(db, organizationId, task.branchId, now);
  const result = recommendDrivers(plan[0]!, drivers, new Set(drivers.map((d) => d.id)), r);
  const name = named(rows);
  return {
    taskId,
    externalOnly: false,
    candidates: result.candidates.map((c, i) => ({ ...c, name: name(c.driverId), recommended: i === 0 })),
    excluded: [...excluded, ...result.excluded].map((e) => ({ ...e, name: name(e.driverId) })),
  };
}

/** Two-order batch proposals among a branch's waiting orders, best saving first. */
export async function branchBatches(db: Db, organizationId: string, branchId: string, now = new Date()) {
  const r = await rules(db, organizationId, branchId);
  if (r.externalOnly) return { externalOnly: true, proposals: [], unplaced: [] };
  const waiting = (
    await db
      .select({ task: dispatchDeliveryTasks })
      .from(dispatchDeliveryTasks)
      .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
      // Online orders still waiting for the branch to accept them aren't offered to drivers.
      .where(and(eq(dispatchDeliveryTasks.organizationId, organizationId), eq(dispatchDeliveryTasks.branchId, branchId), eq(dispatchDeliveryTasks.deliveryState, "planning"), ne(coreOrders.commercialState, "pending")))
  ).map((r) => r.task);
  // Orders already planned on a draft run aren't free to pair.
  const planned = waiting.length
    ? await db.select({ id: dispatchAssignments.deliveryTaskId }).from(dispatchAssignments).where(and(inArray(dispatchAssignments.deliveryTaskId, waiting.map((t) => t.id)), inArray(dispatchAssignments.state, ["proposed", "soft", "locked", "active"])))
    : [];
  const free = waiting.filter((t) => !planned.some((p) => p.id === t.id));
  const { plan, unplaced } = await planTasks(db, organizationId, free, now);
  const { drivers, rows } = await planDrivers(db, organizationId, branchId, now);
  const name = named(rows);
  return { externalOnly: false, proposals: batchCandidates(plan, drivers, r).map((p) => ({ ...p, name: name(p.driverId) })), unplaced };
}

/**
 * The best stop order for a draft or locked run from where its driver is now, next to the current
 * order, and next to the dispatcher's own order when `proposal` is given (every stop id of the run,
 * in the new order), so the route editor can show its effect before saving. The dispatcher
 * applies an order with PUT /dispatch/runs/:runId/stops.
 */
export async function runSequence(db: Db, organizationId: string, runId: string, now = new Date(), proposal?: string[]) {
  const [run] = await db.select().from(dispatchRuns).where(and(eq(dispatchRuns.id, runId), eq(dispatchRuns.organizationId, organizationId)));
  if (!run) throw fail(404, "Run not found");
  if (run.state !== "draft" && run.state !== "locked") throw fail(409, `This run is ${run.state} and can't be changed`);
  const { plan, unplaced } = await planTasks(db, organizationId, await liveRunTasks(db, runId), now);
  if (unplaced.length) throw fail(409, "Some orders on this run have no customer or branch coordinates, so Crumb can't sequence it");
  const [driver] = await db.select({ vehicle: dispatchDrivers.vehicle }).from(dispatchDrivers).where(eq(dispatchDrivers.id, run.driverId));
  const [shift] = await db.select({ id: dispatchShifts.id }).from(dispatchShifts).where(and(eq(dispatchShifts.driverId, run.driverId), ne(dispatchShifts.state, "ended")));
  const [gps] = shift ? await db.select().from(dispatchDriverLocations).where(eq(dispatchDriverLocations.shiftId, shift.id)).orderBy(desc(dispatchDriverLocations.recordedAt)).limit(1) : [];
  const vehicle = (driver?.vehicle ?? "motorbike") as Vehicle;
  const current = await remainingStops(db, runId, plan);
  // Without GPS the driver is taken to start at the first pickup.
  const start = gps ? { lat: gps.lat, lng: gps.lng } : current[0]?.point;
  if (!start) throw fail(409, "This run has no stops left to sequence");

  const stops = await db.select().from(dispatchStops).where(eq(dispatchStops.runId, runId)).orderBy(asc(dispatchStops.sequence));
  const idOf = (s: PlanStop) => stops.find((x) => (s.kind === "pickup" ? x.kind === "pickup" && x.branchId === s.branchId : x.deliveryTaskId === s.taskId))!.id;
  const summary = (sim: ReturnType<typeof simulate>) => ({
    drivingMinutes: Math.round(sim.drivingMinutes * 10) / 10,
    finishAt: sim.finishAt,
    tasks: Object.fromEntries(Object.entries(sim.tasks).map(([id, t]) => [id, { deliveredAt: t.deliveredAt, marginMinutes: Math.round(t.marginMinutes * 10) / 10 }])),
  });
  const best = sequenceStops(start, now, plan, vehicle);
  // Stops of cancelled orders stay at the end, so the order can be sent back as every stop of the run.
  const rest = (ids: string[]) => [...ids, ...stops.map((x) => x.id).filter((id) => !ids.includes(id))];
  const currentIds = rest(current.map(idOf));
  const bestIds = rest(best.stops.map(idOf));
  let proposed: (ReturnType<typeof summary> & { stopIds: string[] }) | null = null;
  if (proposal) {
    if (proposal.length !== stops.length || new Set(proposal).size !== stops.length || proposal.some((id) => !stops.some((x) => x.id === id))) throw fail(400, "Send every stop of the run exactly once");
    // The same remaining stops as now, in the dispatcher's order; stops already done stay out of it.
    const order = (s: PlanStop) => proposal.indexOf(idOf(s));
    const mine = [...current].sort((a, b) => order(a) - order(b));
    for (const s of mine) {
      if (s.kind !== "dropoff") continue;
      const t = plan.find((x) => x.id === s.taskId)!;
      const pickup = mine.findIndex((x) => x.kind === "pickup" && x.branchId === t.branchId);
      if (pickup > mine.indexOf(s)) throw fail(409, "A drop-off can't come before its pickup");
    }
    proposed = { stopIds: proposal, ...summary(simulate(start, now, mine, plan, vehicle)) };
  }
  return {
    runId,
    version: run.version,
    current: { stopIds: currentIds, ...summary(simulate(start, now, current, plan, vehicle)) },
    recommended: { stopIds: bestIds, ...summary(best.simulation) },
    proposed,
    changed: bestIds.join() !== currentIds.join(),
  };
}
