import { and, asc, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { makeEvent, newId, type Actor, type CrumbEvent } from "@crumb/core";
import { ASSIGNMENT, DELIVERY, KITCHEN, RETURN_WINDOW_MS, RUN, SHIFT, TransitionError, canTransition, driverStatus, isReturning, isTerminal, predictedDeliveryAt, queueOf, readyWaitMinutes, rescueCause, scheduledAhead, slaAnchor, slaSnapshot, slaStatus, transition, type DeliveryAction, type DeliveryState, type KitchenAction, type RunAction, type ShiftAction } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { recordEvents } from "./events";
import { extraPrepMinutes } from "./branch-busy";
import { createStaff } from "./staff";
import { assertCashSettled, recordCollection } from "./dispatch-cod";
import { checkDeliveryPin, pinAtPickup, withoutPin } from "./dispatch-pin";
import { travelMinutes } from "./dispatch-travel";
import { assertInternalFleet, driverBranches, pooledDriverIds, protectionWarning, settingValues } from "./dispatch-fleet";

const { branches, brands, coreStaff, coreOrders, coreBranchLocations, coreLocations, dispatchDrivers, dispatchDriverBranches, dispatchDriverLogins, dispatchDriverSessions, dispatchShifts, dispatchDriverLocations, dispatchDeliveryTasks, dispatchRuns, dispatchStops, dispatchAssignments, dispatchRouteVersions } = schema;

/*
 * Crumb Dispatch phase 1 (vault: specs/Crumb Dispatch PRD, section 92): drivers, shifts, GPS,
 * delivery tasks, runs and stops. Callers send actions; each one is checked against the state
 * machines in @crumb/dispatch and a version number, so two dispatchers can't both win.
 */

const fail = (status: 400 | 404 | 409, message: string) => Object.assign(new Error(message), { status });
type Tx = Db;

function step<T>(fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (err instanceof TransitionError) throw fail(409, (err as Error).message);
    throw err;
  }
}

async function branchOf(tx: Tx, organizationId: string, branchId: string) {
  const [b] = await tx.select({ id: branches.id, brandId: branches.brandId }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(and(eq(branches.id, branchId), eq(brands.organizationId, organizationId)));
  if (!b) throw fail(404, "Branch not found in this organization");
  return b;
}

// ---------------------------------------------------------------- drivers and shifts

export const VEHICLES = ["motorbike", "car", "bicycle", "on_foot"] as const;
export const EMPLOYMENTS = ["employee", "freelancer"] as const;

export interface DriverInput {
  /** An existing staff member, or leave it out and send staff to add them to Core first. */
  staffId?: string;
  staff?: { name: string; phone: string };
  homeBranchId: string;
  /** Extra branches the driver may pick up from. */
  branchIds?: string[];
  capacityUnits?: number;
  codLimit?: number | null;
  vehicle?: "motorbike" | "car" | "bicycle" | "on_foot";
  employment?: "employee" | "freelancer";
}

export async function createDriver(db: Db, organizationId: string, input: DriverInput): Promise<string> {
  return db.transaction(async (tx) => {
    if (input.capacityUnits !== undefined && (!Number.isInteger(input.capacityUnits) || input.capacityUnits < 1)) throw fail(400, "Capacity must be a whole number of at least 1");
    if (input.codLimit != null && (!Number.isInteger(input.codLimit) || input.codLimit < 0)) throw fail(400, "Cash limit must be whole, non-negative minor units");
    const extra = [...new Set((input.branchIds ?? []).filter((b) => b !== input.homeBranchId))];
    for (const b of [input.homeBranchId, ...extra]) await branchOf(tx as Tx, organizationId, b);
    const staff = input.staffId
      ? (await tx.select().from(coreStaff).where(and(eq(coreStaff.id, input.staffId), eq(coreStaff.organizationId, organizationId))))[0]
      : input.staff
        ? await createStaff(tx as Tx, organizationId, { name: input.staff.name, phone: input.staff.phone, branchIds: [input.homeBranchId, ...extra] })
        : undefined;
    if (!staff) throw fail(404, "Staff member not found in this organization");
    const id = newId("driver");
    await tx.insert(dispatchDrivers).values({ id, organizationId, staffId: staff.id, homeBranchId: input.homeBranchId, capacityUnits: input.capacityUnits ?? 4, codLimit: input.codLimit ?? null, vehicle: input.vehicle ?? "motorbike", employment: input.employment ?? "employee" });
    if (extra.length) await tx.insert(dispatchDriverBranches).values(extra.map((branchId) => ({ driverId: id, branchId })));
    return id;
  });
}

/** The branches a driver may pick up from besides their home branch (pools not included). */
export async function extraBranchIds(db: Db, driverId: string): Promise<string[]> {
  return (await db.select({ branchId: dispatchDriverBranches.branchId }).from(dispatchDriverBranches).where(eq(dispatchDriverBranches.driverId, driverId))).map((r) => r.branchId);
}

export interface DriverChanges {
  /** Extra branches the driver may pick up from, replacing the current ones. */
  branchIds?: string[];
  capacityUnits?: number;
  vehicle?: (typeof VEHICLES)[number];
  employment?: (typeof EMPLOYMENTS)[number];
  active?: boolean;
}

/**
 * Changes a driver's fleet set-up. Taking a driver off the fleet waits until their shift has ended,
 * and signs them out of the driver app. Answers the driver before and after, for the audit.
 */
export async function updateDriver(db: Db, organizationId: string, driverId: string, changes: DriverChanges) {
  return db.transaction(async (tx) => {
    const before = await driverOf(tx as Tx, organizationId, driverId);
    const set: Partial<typeof dispatchDrivers.$inferInsert> = {};
    if (changes.capacityUnits !== undefined) {
      if (!Number.isInteger(changes.capacityUnits) || changes.capacityUnits < 1) throw fail(400, "Capacity must be a whole number of at least 1");
      set.capacityUnits = changes.capacityUnits;
    }
    if (changes.vehicle !== undefined) set.vehicle = changes.vehicle;
    if (changes.employment !== undefined) set.employment = changes.employment;
    if (changes.active !== undefined && changes.active !== before.active) {
      if (!changes.active) {
        const [open] = await tx.select({ id: dispatchShifts.id }).from(dispatchShifts).where(and(eq(dispatchShifts.driverId, driverId), ne(dispatchShifts.state, "ended")));
        if (open) throw fail(409, "End the driver's shift first");
        await tx.update(dispatchDriverSessions).set({ revokedAt: new Date() }).where(and(eq(dispatchDriverSessions.driverId, driverId), isNull(dispatchDriverSessions.revokedAt)));
      }
      set.active = changes.active;
    }
    const oldExtra = await extraBranchIds(tx as Tx, driverId);
    let extra = oldExtra;
    if (changes.branchIds !== undefined) {
      extra = [...new Set(changes.branchIds.filter((b) => b !== before.homeBranchId))];
      for (const b of extra) await branchOf(tx as Tx, organizationId, b);
      const [open] = await tx.select({ branchId: dispatchShifts.branchId }).from(dispatchShifts).where(and(eq(dispatchShifts.driverId, driverId), ne(dispatchShifts.state, "ended")));
      if (open && open.branchId !== before.homeBranchId && !extra.includes(open.branchId)) throw fail(409, "The driver is on shift at that branch. End the shift first");
      await tx.delete(dispatchDriverBranches).where(eq(dispatchDriverBranches.driverId, driverId));
      if (extra.length) await tx.insert(dispatchDriverBranches).values(extra.map((branchId) => ({ driverId, branchId })));
    }
    const [after] = Object.keys(set).length ? await tx.update(dispatchDrivers).set({ ...set, updatedAt: new Date() }).where(eq(dispatchDrivers.id, driverId)).returning() : [before];
    return { before: { ...before, branchIds: oldExtra }, after: { ...after!, branchIds: extra } };
  });
}

/**
 * Everyone in a branch's own fleet, for setting drivers up: drivers based there or approved to pick
 * up there, including ones taken off the fleet, with whether they can sign in to the driver app.
 * Pool drivers are set up at their home branch. Never answers the PIN.
 */
export async function fleetDrivers(db: Db, organizationId: string, branchId: string) {
  await branchOf(db, organizationId, branchId);
  const extra = db.select({ driverId: dispatchDriverBranches.driverId }).from(dispatchDriverBranches).where(eq(dispatchDriverBranches.branchId, branchId));
  const rows = await db
    .select({ driver: dispatchDrivers, name: coreStaff.name, phone: coreStaff.phone, loginPhone: dispatchDriverLogins.phone, pinSetAt: dispatchDriverLogins.pinSetAt })
    .from(dispatchDrivers)
    .innerJoin(coreStaff, eq(coreStaff.id, dispatchDrivers.staffId))
    .leftJoin(dispatchDriverLogins, eq(dispatchDriverLogins.driverId, dispatchDrivers.id))
    .where(and(eq(dispatchDrivers.organizationId, organizationId), or(eq(dispatchDrivers.homeBranchId, branchId), inArray(dispatchDrivers.id, extra))))
    .orderBy(desc(dispatchDrivers.active), asc(coreStaff.name));
  const ids = rows.map((r) => r.driver.id);
  const links = ids.length ? await db.select().from(dispatchDriverBranches).where(inArray(dispatchDriverBranches.driverId, ids)) : [];
  return rows.map(({ driver, name, phone, loginPhone, pinSetAt }) => ({
    driver,
    name,
    phone,
    branchIds: links.filter((l) => l.driverId === driver.id).map((l) => l.branchId),
    login: loginPhone ? { phone: loginPhone, pinSetAt } : null,
  }));
}

async function driverOf(tx: Tx, organizationId: string, driverId: string) {
  const [d] = await tx.select().from(dispatchDrivers).where(and(eq(dispatchDrivers.id, driverId), eq(dispatchDrivers.organizationId, organizationId)));
  if (!d) throw fail(404, "Driver not found in this organization");
  return d;
}

/** Refuses a driver whose home branch would drop below its protected drivers, unless overridden (PRD section 45). */
async function guardProtection(tx: Tx, organizationId: string, driver: { id: string; homeBranchId: string }, branchIds: string[], override?: boolean) {
  if (override) return;
  const warning = await protectionWarning(tx, organizationId, driver, branchIds);
  if (warning) throw fail(409, `${warning}. Overriding needs dispatch.warning.override and a reason.`);
}

export async function startShift(db: Db, organizationId: string, driverId: string, branchId: string): Promise<string> {
  return db.transaction(async (tx) => {
    const driver = await driverOf(tx as Tx, organizationId, driverId);
    if (!driver.active) throw fail(409, "Driver is inactive");
    if (!(await driverBranches(tx as Tx, driver)).has(branchId)) throw fail(409, "Driver isn't authorized for this branch");
    const [open] = await tx.select({ id: dispatchShifts.id }).from(dispatchShifts).where(and(eq(dispatchShifts.driverId, driverId), ne(dispatchShifts.state, "ended")));
    if (open) throw fail(409, "Driver already has an open shift");
    const id = newId("shift");
    await tx.insert(dispatchShifts).values({ id, organizationId, driverId, branchId });
    return id;
  });
}

export async function shiftAction(db: Db, organizationId: string, shiftId: string, action: ShiftAction): Promise<string> {
  return db.transaction(async (tx) => {
    const [shift] = await tx.select().from(dispatchShifts).where(and(eq(dispatchShifts.id, shiftId), eq(dispatchShifts.organizationId, organizationId)));
    if (!shift) throw fail(404, "Shift not found");
    const next = step(() => transition(SHIFT, shift.state, action));
    if (next === "ended") {
      const [busy] = await tx.select({ id: dispatchRuns.id }).from(dispatchRuns).where(and(eq(dispatchRuns.driverId, shift.driverId), inArray(dispatchRuns.state, ["locked", "active"])));
      if (busy) throw fail(409, "Driver still has a committed run");
      await assertCashSettled(tx as Tx, shiftId);
    }
    await tx.update(dispatchShifts).set({ state: next, endedAt: next === "ended" ? new Date() : null, updatedAt: new Date() }).where(eq(dispatchShifts.id, shiftId));
    return next;
  });
}

export interface LocationPoint {
  lat: number;
  lng: number;
  accuracyM?: number | null;
  heading?: number | null;
  speedKmh?: number | null;
  recordedAt: string;
}

/** Stores GPS points against the driver's open shift. Without an open shift nothing is kept (PRD section 81). */
export async function recordLocations(db: Db, organizationId: string, driverId: string, points: LocationPoint[]): Promise<number> {
  const valid = points.filter((p) => Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 && !Number.isNaN(Date.parse(p.recordedAt)));
  if (!valid.length) return 0;
  await driverOf(db, organizationId, driverId);
  const [shift] = await db.select({ id: dispatchShifts.id }).from(dispatchShifts).where(and(eq(dispatchShifts.driverId, driverId), ne(dispatchShifts.state, "ended")));
  if (!shift) throw fail(409, "No open shift: location isn't recorded off shift");
  await db.insert(dispatchDriverLocations).values(valid.map((p) => ({ driverId, shiftId: shift.id, lat: p.lat, lng: p.lng, accuracyM: p.accuracyM ?? null, heading: p.heading ?? null, speedKmh: p.speedKmh ?? null, recordedAt: new Date(p.recordedAt) })));
  return valid.length;
}

// ---------------------------------------------------------------- delivery tasks

/**
 * Keeps a delivery order's task in step with the order: creates it the first time (cash orders
 * collect the total at the door), cancels it when the order is cancelled before pickup and
 * follows a changed cash total until pickup.
 * Called inside the order's own transaction when the organization has Crumb Dispatch on.
 */
export async function syncDeliveryTask(tx: Tx, order: { id: string; organizationId: string; branchId: string; channel: string; commercialState: string; total: number; paymentType: string | null; placedAt: Date; scheduledFor: Date | null }): Promise<void> {
  const [task] = await tx.select().from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.orderId, order.id));
  if (!task) {
    if (order.channel !== "delivery" || order.commercialState === "cancelled") return;
    await tx.insert(dispatchDeliveryTasks).values({
      id: newId("deliveryTask"),
      organizationId: order.organizationId,
      branchId: order.branchId,
      orderId: order.id,
      codAmount: order.paymentType === "cash" ? order.total : 0,
      ...(await taskTiming(tx, order)),
    });
    return;
  }
  // Once the food has left the branch, the driver resolves the task as delivered or failed.
  if (order.commercialState === "cancelled" && canTransition(DELIVERY, task.deliveryState, "CANCEL")) {
    await tx.update(dispatchDeliveryTasks).set({ deliveryState: "cancelled", kitchenState: isTerminal(KITCHEN, task.kitchenState) ? task.kitchenState : "cancelled", version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: new Date() }).where(eq(dispatchDeliveryTasks.id, task.id));
    await tx.update(dispatchAssignments).set({ state: "cancelled", reason: "Order cancelled", updatedAt: new Date() }).where(and(eq(dispatchAssignments.deliveryTaskId, task.id), inArray(dispatchAssignments.state, ["proposed", "soft", "locked", "active"])));
    return;
  }
  // An order changed before pickup (staff edited the lines or payment) carries the new cash amount to the door.
  const cod = order.paymentType === "cash" ? order.total : 0;
  if (order.commercialState !== "cancelled" && cod !== task.codAmount && canTransition(DELIVERY, task.deliveryState, "CANCEL")) {
    await tx.update(dispatchDeliveryTasks).set({ codAmount: cod, version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: new Date() }).where(eq(dispatchDeliveryTasks.id, task.id));
  }
  // A scheduled order moved to another time takes its timing along, until the kitchen starts on it or a driver has it.
  if (order.scheduledFor && order.commercialState !== "cancelled" && task.deliveryState === "planning" && task.kitchenState === "queued") {
    const timing = await taskTiming(tx, order);
    if (timing.slaTargetAt.getTime() !== task.slaTargetAt?.getTime()) {
      await tx.update(dispatchDeliveryTasks).set({ ...timing, version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: new Date() }).where(eq(dispatchDeliveryTasks.id, task.id));
    }
  }
}

/**
 * A task's SLA and predicted ready time, fixed from the branch's policy now (PRD section 13). A
 * scheduled order counts from its promised time less the target, so the target is the promised time.
 */
async function taskTiming(tx: Tx, order: { organizationId: string; branchId: string; placedAt: Date; scheduledFor: Date | null }) {
  const settings = await settingValues(tx, order.organizationId, order.branchId);
  const anchor = slaAnchor(order.placedAt, order.scheduledFor, settings["dispatch.sla_target_minutes"]);
  const sla = slaSnapshot(anchor, { targetMinutes: settings["dispatch.sla_target_minutes"], warningMinutes: settings["dispatch.sla_warning_minutes"], criticalMinutes: settings["dispatch.sla_critical_minutes"] });
  // Busy mode: the branch asked for more time on new orders (branch-busy.ts).
  const extra = await extraPrepMinutes(tx, order.organizationId, order.branchId);
  return { predictedReadyAt: new Date(anchor.getTime() + (settings["dispatch.prep_minutes"] + extra) * 60_000), slaTargetAt: sla.targetAt, slaWarningAt: sla.warningAt, slaCriticalAt: sla.criticalAt };
}

async function taskOf(tx: Tx, organizationId: string, taskId: string) {
  const [t] = await tx.select().from(dispatchDeliveryTasks).where(and(eq(dispatchDeliveryTasks.id, taskId), eq(dispatchDeliveryTasks.organizationId, organizationId)));
  if (!t) throw fail(404, "Delivery task not found");
  return t;
}

/** Online orders still waiting for the branch to accept them (manual accept) aren't the drivers' yet. */
async function assertAccepted(tx: Tx, orderIds: string[]) {
  if (!orderIds.length) return;
  const [waiting] = await tx.select({ ref: coreOrders.externalRef }).from(coreOrders).where(and(inArray(coreOrders.id, orderIds), eq(coreOrders.commercialState, "pending")));
  if (waiting) throw fail(409, `Order ${waiting.ref} is waiting for the branch to accept it`);
}

/** Saves a task change only if nobody changed the task since the caller read it. */
async function saveTask(tx: Tx, taskId: string, expectedVersion: number, set: Partial<typeof dispatchDeliveryTasks.$inferInsert>) {
  const done = await tx
    .update(dispatchDeliveryTasks)
    .set({ ...set, version: sql`${dispatchDeliveryTasks.version} + 1`, updatedAt: new Date() })
    .where(and(eq(dispatchDeliveryTasks.id, taskId), eq(dispatchDeliveryTasks.version, expectedVersion)))
    .returning({ version: dispatchDeliveryTasks.version });
  if (!done.length) throw fail(409, "Someone else changed this order first. Refresh and try again.");
  return done[0]!.version;
}

/** A kitchen's estimate of when the food will be ready, while it's still queued or preparing (PRD section 14). */
export async function setPredictedReady(db: Db, organizationId: string, taskId: string, at: Date, expectedVersion: number): Promise<number> {
  return db.transaction(async (tx) => {
    const task = await taskOf(tx as Tx, organizationId, taskId);
    if (task.kitchenState !== "queued" && task.kitchenState !== "preparing") throw fail(409, `The order is already ${task.kitchenState}`);
    return saveTask(tx as Tx, taskId, expectedVersion, { predictedReadyAt: at });
  });
}

export async function kitchenAction(db: Db, organizationId: string, taskId: string, action: KitchenAction, expectedVersion: number): Promise<number> {
  return db.transaction(async (tx) => {
    const task = await taskOf(tx as Tx, organizationId, taskId);
    const next = step(() => transition(KITCHEN, task.kitchenState, action));
    return saveTask(tx as Tx, taskId, expectedVersion, { kitchenState: next, readyAt: next === "ready" ? new Date() : task.readyAt });
  });
}

// ---------------------------------------------------------------- runs

async function eventBase(tx: Tx, organizationId: string, branchId: string, actor: Actor) {
  const b = await branchOf(tx, organizationId, branchId);
  return { organizationId, brandId: b.brandId, branchId, source: "dispatch" as const, actor };
}

/**
 * Plans a run for one driver: a pickup at each branch, then a drop-off per task, all as soft
 * assignments. Nothing is committed until the run is locked.
 */
export async function createRun(db: Db, organizationId: string, input: { driverId: string; taskIds: string[]; overrideProtection?: boolean }, actor: Actor): Promise<string> {
  const taskIds = [...new Set(input.taskIds)];
  if (!taskIds.length) throw fail(400, "A run needs at least one order");
  return db.transaction(async (tx) => {
    const driver = await driverOf(tx as Tx, organizationId, input.driverId);
    if (!driver.active) throw fail(409, "Driver is inactive");
    const tasks = await tx.select().from(dispatchDeliveryTasks).where(and(inArray(dispatchDeliveryTasks.id, taskIds), eq(dispatchDeliveryTasks.organizationId, organizationId)));
    if (tasks.length !== taskIds.length) throw fail(404, "Delivery task not found");
    const notPlanning = tasks.find((t) => t.deliveryState !== "planning");
    if (notPlanning) throw fail(409, `Order ${notPlanning.orderId} is already ${notPlanning.deliveryState}`);
    const allowed = await driverBranches(tx as Tx, driver);
    if (tasks.some((t) => !allowed.has(t.branchId))) throw fail(409, "Driver isn't authorized for one of these branches");
    if (tasks.reduce((n, t) => n + t.capacityUnits, 0) > driver.capacityUnits) throw fail(409, "These orders are more than the driver can carry");
    await assertInternalFleet(tx as Tx, organizationId, tasks.map((t) => t.branchId));
    await guardProtection(tx as Tx, organizationId, driver, tasks.map((t) => t.branchId), input.overrideProtection);
    await assertAccepted(tx as Tx, tasks.map((t) => t.orderId));

    const runId = newId("run");
    await tx.insert(dispatchRuns).values({ id: runId, organizationId, driverId: driver.id, createdBy: actor.id });
    const ordered = taskIds.map((id) => tasks.find((t) => t.id === id)!);
    const pickups = [...new Set(ordered.map((t) => t.branchId))];
    await tx.insert(dispatchStops).values([
      ...pickups.map((branchId, i) => ({ id: newId("stop"), runId, sequence: i + 1, kind: "pickup" as const, branchId })),
      ...ordered.map((t, i) => ({ id: newId("stop"), runId, sequence: pickups.length + i + 1, kind: "dropoff" as const, deliveryTaskId: t.id })),
    ]);
    try {
      await tx.insert(dispatchAssignments).values(ordered.map((t) => ({ id: newId("assignment"), organizationId, deliveryTaskId: t.id, runId, driverId: driver.id, state: "soft" as const, createdBy: actor.id })));
    } catch {
      throw fail(409, "One of these orders was just planned on another run. Refresh and try again.");
    }
    await saveRoute(tx as Tx, runId, "planned", actor);
    return runId;
  });
}

async function runOf(tx: Tx, organizationId: string, runId: string) {
  const [r] = await tx.select().from(dispatchRuns).where(and(eq(dispatchRuns.id, runId), eq(dispatchRuns.organizationId, organizationId)));
  if (!r) throw fail(404, "Run not found");
  return r;
}

async function saveRun(tx: Tx, runId: string, expectedVersion: number, set: Partial<typeof dispatchRuns.$inferInsert>) {
  const done = await tx
    .update(dispatchRuns)
    .set({ ...set, version: sql`${dispatchRuns.version} + 1`, updatedAt: new Date() })
    .where(and(eq(dispatchRuns.id, runId), eq(dispatchRuns.version, expectedVersion)))
    .returning({ version: dispatchRuns.version });
  if (!done.length) throw fail(409, "Someone else changed this run first. Refresh and try again.");
  return done[0]!.version;
}

/** The run's live assignments with their tasks, in stop order. */
async function runTasks(tx: Tx, runId: string) {
  return tx
    .select({ assignment: dispatchAssignments, task: dispatchDeliveryTasks })
    .from(dispatchAssignments)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
    .innerJoin(dispatchStops, and(eq(dispatchStops.runId, runId), eq(dispatchStops.deliveryTaskId, dispatchAssignments.deliveryTaskId)))
    .where(and(eq(dispatchAssignments.runId, runId), inArray(dispatchAssignments.state, ["proposed", "soft", "locked", "active"])))
    .orderBy(asc(dispatchStops.sequence));
}

/**
 * LOCK commits the run: its assignments lock and its orders count as assigned (DRIVER_ASSIGNED).
 * CANCEL releases its orders back to planning. START happens by itself at the first pickup.
 */
export async function runAction(db: Db, organizationId: string, runId: string, action: Extract<RunAction, "LOCK" | "CANCEL">, expectedVersion: number, actor: Actor, reason?: string): Promise<number> {
  return db.transaction(async (tx) => {
    const run = await runOf(tx as Tx, organizationId, runId);
    const next = step(() => transition(RUN, run.state, action));
    const rows = await runTasks(tx as Tx, runId);
    const events: CrumbEvent[] = [];
    for (const { assignment, task } of rows) {
      if (action === "LOCK") {
        const state = step(() => transition(ASSIGNMENT, assignment.state, "LOCK"));
        const delivery = step(() => transition(DELIVERY, task.deliveryState, "ASSIGN"));
        await tx.update(dispatchAssignments).set({ state, reason: reason ?? null, updatedAt: new Date() }).where(eq(dispatchAssignments.id, assignment.id));
        await saveTask(tx as Tx, task.id, task.version, { deliveryState: delivery });
        events.push(makeEvent({ ...(await eventBase(tx as Tx, organizationId, task.branchId, actor)), type: "DRIVER_ASSIGNED", entityId: task.orderId, after: { driverId: run.driverId, runId }, metadata: { deliveryTaskId: task.id }, reason: reason ?? null }));
      } else {
        await tx.update(dispatchAssignments).set({ state: step(() => transition(ASSIGNMENT, assignment.state, "CANCEL")), reason: reason ?? null, updatedAt: new Date() }).where(eq(dispatchAssignments.id, assignment.id));
        if (task.deliveryState === "assigned") await saveTask(tx as Tx, task.id, task.version, { deliveryState: step(() => transition(DELIVERY, task.deliveryState, "UNASSIGN")) });
      }
    }
    const version = await saveRun(tx as Tx, runId, expectedVersion, { state: next });
    await recordEvents(tx as unknown as Db, events);
    return version;
  });
}

/**
 * A driver or dispatcher action on one delivery task, from pickup to the door. Picking up the
 * first order starts the run; resolving the last one completes it. Completing an order that has a
 * delivery PIN needs the customer's PIN (see dispatch-pin.ts).
 */
export async function taskAction(db: Db, organizationId: string, taskId: string, action: Exclude<DeliveryAction, "ASSIGN" | "UNASSIGN">, expectedVersion: number, actor: Actor, reason?: string, pin?: unknown, at?: Date): Promise<{ state: DeliveryState; version: number }> {
  // Before the transaction, so a wrong PIN still counts when the completion fails.
  const proof = action === "COMPLETE_DELIVERY" ? await checkDeliveryPin(db, organizationId, taskId, pin) : null;
  return db.transaction(async (tx) => {
    const task = await taskOf(tx as Tx, organizationId, taskId);
    const next = step(() => transition(DELIVERY, task.deliveryState, action));
    const [assignment] = await tx.select().from(dispatchAssignments).where(and(eq(dispatchAssignments.deliveryTaskId, taskId), inArray(dispatchAssignments.state, ["locked", "active"])));
    const run = assignment ? await runOf(tx as Tx, organizationId, assignment.runId) : null;
    // A step the driver took offline keeps the time they took it (Driver App PRD section 72).
    const now = at ?? new Date();
    const events: CrumbEvent[] = [];
    const base = await eventBase(tx as Tx, organizationId, task.branchId, actor);
    const meta = { deliveryTaskId: task.id, runId: run?.id ?? null, driverId: run?.driverId ?? null };

    if (action === "CANCEL") {
      const version = await saveTask(tx as Tx, taskId, expectedVersion, { deliveryState: next, kitchenState: isTerminal(KITCHEN, task.kitchenState) ? task.kitchenState : "cancelled" });
      await tx.update(dispatchAssignments).set({ state: "cancelled", reason: reason ?? null, updatedAt: now }).where(and(eq(dispatchAssignments.deliveryTaskId, taskId), inArray(dispatchAssignments.state, ["proposed", "soft", "locked", "active"])));
      if (run) await finishRunIfDone(tx as Tx, run.id);
      return { state: next, version };
    }

    if (!assignment || !run) throw fail(409, "This order isn't on a committed run");
    const set: Partial<typeof dispatchDeliveryTasks.$inferInsert> = { deliveryState: next };
    if (action === "PICK_UP") {
      set.pickedUpAt = now;
      set.deliveryPin = await pinAtPickup(tx as unknown as Db, task);
      if (!isTerminal(KITCHEN, task.kitchenState)) set.kitchenState = "handed_off";
      if (run.state === "locked") await saveRun(tx as Tx, run.id, run.version, { state: step(() => transition(RUN, run.state, "START")), startedAt: now });
      if (assignment.state === "locked") await tx.update(dispatchAssignments).set({ state: step(() => transition(ASSIGNMENT, assignment.state, "START")), updatedAt: now }).where(eq(dispatchAssignments.id, assignment.id));
      events.push(makeEvent({ ...base, type: "ORDER_PICKED_UP", entityId: task.orderId, metadata: meta }, now));
    }
    if (action === "ARRIVE_CUSTOMER") await tx.update(dispatchStops).set({ arrivedAt: now }).where(and(eq(dispatchStops.runId, run.id), eq(dispatchStops.deliveryTaskId, taskId)));
    if (action === "COMPLETE_DELIVERY" || action === "FAIL_DELIVERY") {
      if (action === "COMPLETE_DELIVERY") {
        set.deliveredAt = now;
        if (proof === "pin") set.pinVerifiedAt = now;
        await recordCollection(tx as Tx, task, run.driverId, actor);
      }
      await tx.update(dispatchAssignments).set({ state: step(() => transition(ASSIGNMENT, assignment.state, "COMPLETE")), reason: reason ?? null, updatedAt: now }).where(eq(dispatchAssignments.id, assignment.id));
      await tx.update(dispatchStops).set({ completedAt: now }).where(and(eq(dispatchStops.runId, run.id), eq(dispatchStops.deliveryTaskId, taskId)));
      events.push(makeEvent({ ...base, type: "DELIVERY_COMPLETED", entityId: task.orderId, after: { outcome: action === "COMPLETE_DELIVERY" ? "delivered" : "failed", proof }, metadata: meta, reason: reason ?? null }, now));
    }
    const version = await saveTask(tx as Tx, taskId, expectedVersion, set);
    if (action === "COMPLETE_DELIVERY" || action === "FAIL_DELIVERY") await finishRunIfDone(tx as Tx, run.id);
    await recordEvents(tx as unknown as Db, events);
    return { state: next, version };
  });
}

/** Completes an active run once none of its orders is still on the way. */
async function finishRunIfDone(tx: Tx, runId: string) {
  const [run] = await tx.select().from(dispatchRuns).where(eq(dispatchRuns.id, runId));
  if (!run || run.state !== "active") return;
  const left = await runTasks(tx, runId);
  if (left.length) return;
  await saveRun(tx, runId, run.version, { state: step(() => transition(RUN, run.state, "COMPLETE")), completedAt: new Date() });
}

/** A run with its stops in order, for the console and the driver. */
export async function getRun(db: Db, organizationId: string, runId: string) {
  const run = await runOf(db, organizationId, runId);
  const stops = await db.select().from(dispatchStops).where(eq(dispatchStops.runId, runId)).orderBy(asc(dispatchStops.sequence));
  const assignments = await db.select().from(dispatchAssignments).where(eq(dispatchAssignments.runId, runId));
  const [route] = await db.select({ version: dispatchRouteVersions.version }).from(dispatchRouteVersions).where(eq(dispatchRouteVersions.runId, runId)).orderBy(desc(dispatchRouteVersions.version)).limit(1);
  return { run, stops, assignments, routeVersion: route?.version ?? null };
}

/**
 * Delivery tasks of a branch that aren't finished, with their order, oldest first. Each carries
 * its SLA state, predicted delivery, ready wait, rescue cause and console queue (PRD section 11).
 */
export async function openTasks(db: Db, organizationId: string, branchId: string, now = new Date()) {
  const settings = await settingValues(db, organizationId, branchId);
  const rows = await db
    .select({ task: dispatchDeliveryTasks, order: { id: coreOrders.id, externalRef: coreOrders.externalRef, source: coreOrders.source, total: coreOrders.total, placedAt: coreOrders.placedAt, scheduledFor: coreOrders.scheduledFor, addressId: coreOrders.addressId } })
    .from(dispatchDeliveryTasks)
    .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
    // An online order waiting for the branch to accept it joins the queue once accepted.
    .where(and(eq(dispatchDeliveryTasks.organizationId, organizationId), eq(dispatchDeliveryTasks.branchId, branchId), inArray(dispatchDeliveryTasks.deliveryState, ["planning", "assigned", "at_pickup", "picked_up", "at_customer"]), ne(coreOrders.commercialState, "pending")))
    .orderBy(asc(coreOrders.placedAt));
  return rows.map((r) => {
    const t = r.task;
    const predicted = predictedDeliveryAt(t, now, travelMinutes(t, settings["dispatch.travel_minutes"]));
    const readyWait = readyWaitMinutes(t, now);
    const out = { ...r, task: withoutPin(t) };
    // A scheduled order waits in Scheduled until it's due, and can't be at risk before then.
    const ahead = scheduledAhead(r.order.scheduledFor, now, settings["dispatch.sla_target_minutes"]);
    if (!t.slaTargetAt || !t.slaWarningAt || !t.slaCriticalAt) return { ...out, sla: null, predictedDeliveryAt: predicted, readyWaitMinutes: readyWait, rescue: null, queue: queueOf(t, null, ahead) };
    const snapshot = { targetAt: t.slaTargetAt, warningAt: t.slaWarningAt, criticalAt: t.slaCriticalAt };
    const sla = slaStatus(snapshot, now);
    const rescue = ahead ? null : rescueCause(sla, predicted, snapshot, readyWait, settings["dispatch.max_ready_wait_minutes"]);
    return { ...out, sla, predictedDeliveryAt: predicted, readyWaitMinutes: readyWait, rescue, queue: queueOf(t, rescue, ahead) };
  });
}

// ---------------------------------------------------------------- run edits and route versions

/** Saves the run's current stops as its next route version. */
async function saveRoute(tx: Tx, runId: string, change: string, actor: Actor, reason?: string) {
  const stops = await tx.select().from(dispatchStops).where(eq(dispatchStops.runId, runId)).orderBy(asc(dispatchStops.sequence));
  const [last] = await tx.select({ version: dispatchRouteVersions.version }).from(dispatchRouteVersions).where(eq(dispatchRouteVersions.runId, runId)).orderBy(desc(dispatchRouteVersions.version)).limit(1);
  await tx.insert(dispatchRouteVersions).values({
    runId,
    version: (last?.version ?? 0) + 1,
    stops: stops.map((s) => ({ stopId: s.id, kind: s.kind, branchId: s.branchId, deliveryTaskId: s.deliveryTaskId })),
    change,
    reason: reason ?? null,
    createdBy: actor.id,
  });
}

/** Writes stop sequences 1..n in the given order. */
async function renumber(tx: Tx, stopIds: string[]) {
  for (const [i, id] of stopIds.entries()) await tx.update(dispatchStops).set({ sequence: i + 1 }).where(eq(dispatchStops.id, id));
}

/** Only planned or locked runs change shape; once the driver is on the road, exceptions handle it. */
async function editableRun(tx: Tx, organizationId: string, runId: string) {
  const run = await runOf(tx, organizationId, runId);
  if (run.state !== "draft" && run.state !== "locked") throw fail(409, `This run is ${run.state} and can't be changed`);
  return run;
}

/** Puts a planning task on a run: a pickup at its branch if the run has none yet, its drop-off last. */
async function placeTask(tx: Tx, organizationId: string, run: typeof dispatchRuns.$inferSelect, taskId: string, actor: Actor, events: CrumbEvent[], reason?: string, overrideProtection?: boolean) {
  const task = await taskOf(tx, organizationId, taskId);
  if (task.deliveryState !== "planning") throw fail(409, `Order ${task.orderId} is already ${task.deliveryState}`);
  const driver = await driverOf(tx, organizationId, run.driverId);
  if (!(await driverBranches(tx, driver)).has(task.branchId)) throw fail(409, "Driver isn't authorized for this order's branch");
  const carried = await runTasks(tx, run.id);
  if (carried.reduce((n, r) => n + r.task.capacityUnits, 0) + task.capacityUnits > driver.capacityUnits) throw fail(409, "That's more than the driver can carry");
  await assertInternalFleet(tx, organizationId, [task.branchId]);
  await guardProtection(tx, organizationId, driver, [task.branchId], overrideProtection);
  await assertAccepted(tx, [task.orderId]);

  const stops = await tx.select().from(dispatchStops).where(eq(dispatchStops.runId, run.id)).orderBy(asc(dispatchStops.sequence));
  const order = stops.map((s) => s.id);
  if (!stops.some((s) => s.kind === "pickup" && s.branchId === task.branchId)) {
    const pickupId = newId("stop");
    await tx.insert(dispatchStops).values({ id: pickupId, runId: run.id, sequence: 0, kind: "pickup", branchId: task.branchId });
    const lastPickup = stops.map((s) => s.kind).lastIndexOf("pickup");
    order.splice(lastPickup + 1, 0, pickupId);
  }
  const dropoffId = newId("stop");
  await tx.insert(dispatchStops).values({ id: dropoffId, runId: run.id, sequence: 0, kind: "dropoff", deliveryTaskId: task.id });
  order.push(dropoffId);
  await renumber(tx, order);

  const locked = run.state === "locked";
  try {
    await tx.insert(dispatchAssignments).values({ id: newId("assignment"), organizationId, deliveryTaskId: task.id, runId: run.id, driverId: run.driverId, state: locked ? "locked" : "soft", createdBy: actor.id, reason: reason ?? null });
  } catch {
    throw fail(409, "This order was just planned on another run. Refresh and try again.");
  }
  if (locked) {
    await saveTask(tx, task.id, task.version, { deliveryState: step(() => transition(DELIVERY, task.deliveryState, "ASSIGN")) });
    events.push(makeEvent({ ...(await eventBase(tx, organizationId, task.branchId, actor)), type: "DRIVER_ASSIGNED", entityId: task.orderId, after: { driverId: run.driverId, runId: run.id }, metadata: { deliveryTaskId: task.id }, reason: reason ?? null }));
  }
}

/**
 * Takes a task off a run before pickup. Its assignment ends (superseded when it moves to another
 * run, cancelled otherwise), its stops go, and an emptied run is cancelled.
 */
async function liftTask(tx: Tx, organizationId: string, run: typeof dispatchRuns.$inferSelect, taskId: string, ending: "SUPERSEDE" | "CANCEL", reason?: string) {
  const row = (await runTasks(tx, run.id)).find((r) => r.task.id === taskId);
  if (!row) throw fail(404, "This order isn't on that run");
  const { assignment, task } = row;
  if (task.deliveryState !== "planning" && task.deliveryState !== "assigned") throw fail(409, `Order ${task.orderId} is already ${task.deliveryState}`);
  await tx.update(dispatchAssignments).set({ state: step(() => transition(ASSIGNMENT, assignment.state, ending)), reason: reason ?? null, updatedAt: new Date() }).where(eq(dispatchAssignments.id, assignment.id));
  if (task.deliveryState === "assigned") await saveTask(tx, task.id, task.version, { deliveryState: step(() => transition(DELIVERY, task.deliveryState, "UNASSIGN")) });
  await tx.delete(dispatchStops).where(and(eq(dispatchStops.runId, run.id), eq(dispatchStops.deliveryTaskId, taskId)));
  const left = await runTasks(tx, run.id);
  if (!left.some((r) => r.task.branchId === task.branchId)) await tx.delete(dispatchStops).where(and(eq(dispatchStops.runId, run.id), eq(dispatchStops.kind, "pickup"), eq(dispatchStops.branchId, task.branchId)));
  const stops = await tx.select({ id: dispatchStops.id }).from(dispatchStops).where(eq(dispatchStops.runId, run.id)).orderBy(asc(dispatchStops.sequence));
  await renumber(tx, stops.map((s) => s.id));
  return left.length === 0;
}

/** Adds a planning order to a draft or locked run. On a locked run it's assigned straight away. */
export async function addTaskToRun(db: Db, organizationId: string, runId: string, taskId: string, expectedVersion: number, actor: Actor, reason?: string, overrideProtection?: boolean): Promise<number> {
  return db.transaction(async (tx) => {
    const run = await editableRun(tx as Tx, organizationId, runId);
    const events: CrumbEvent[] = [];
    await placeTask(tx as Tx, organizationId, run, taskId, actor, events, reason, overrideProtection);
    const version = await saveRun(tx as Tx, runId, expectedVersion, {});
    await saveRoute(tx as Tx, runId, "added order", actor, reason);
    await recordEvents(tx as unknown as Db, events);
    return version;
  });
}

/** Takes an order off a draft or locked run and returns it to the queue. A run left empty is cancelled. */
export async function removeTaskFromRun(db: Db, organizationId: string, runId: string, taskId: string, expectedVersion: number, actor: Actor, reason?: string): Promise<{ version: number; runState: string }> {
  return db.transaction(async (tx) => {
    const run = await editableRun(tx as Tx, organizationId, runId);
    const empty = await liftTask(tx as Tx, organizationId, run, taskId, "CANCEL", reason);
    const runState = empty ? step(() => transition(RUN, run.state, "CANCEL")) : run.state;
    const version = await saveRun(tx as Tx, runId, expectedVersion, { state: runState });
    await saveRoute(tx as Tx, runId, "removed order", actor, reason);
    return { version, runState };
  });
}

/**
 * Moves an order from one run to another in one step, so it's never on two runs or on none.
 * The target is an existing draft or locked run, or a driver, who gets a new draft run.
 */
export async function moveTask(db: Db, organizationId: string, input: { taskId: string; fromRunId: string; fromVersion: number; to: { runId: string; version: number } | { driverId: string }; overrideProtection?: boolean }, actor: Actor, reason?: string): Promise<{ runId: string; fromVersion: number; version: number }> {
  return db.transaction(async (tx) => {
    const from = await editableRun(tx as Tx, organizationId, input.fromRunId);
    let target: typeof dispatchRuns.$inferSelect;
    if ("runId" in input.to) {
      if (input.to.runId === from.id) throw fail(400, "Pick a different run");
      target = await editableRun(tx as Tx, organizationId, input.to.runId);
    } else {
      const driver = await driverOf(tx as Tx, organizationId, input.to.driverId);
      if (!driver.active) throw fail(409, "Driver is inactive");
      const id = newId("run");
      await tx.insert(dispatchRuns).values({ id, organizationId, driverId: driver.id, createdBy: actor.id });
      target = await runOf(tx as Tx, organizationId, id);
    }
    if (target.driverId === from.driverId && !("runId" in input.to)) throw fail(400, "The order is already with this driver");
    const empty = await liftTask(tx as Tx, organizationId, from, input.taskId, "SUPERSEDE", reason);
    const fromVersion = await saveRun(tx as Tx, from.id, input.fromVersion, { state: empty ? step(() => transition(RUN, from.state, "CANCEL")) : from.state });
    await saveRoute(tx as Tx, from.id, "moved order out", actor, reason);
    const events: CrumbEvent[] = [];
    await placeTask(tx as Tx, organizationId, target, input.taskId, actor, events, reason, input.overrideProtection);
    const version = "runId" in input.to ? await saveRun(tx as Tx, target.id, input.to.version, {}) : target.version;
    await saveRoute(tx as Tx, target.id, "runId" in input.to ? "moved order in" : "planned", actor, reason);
    await recordEvents(tx as unknown as Db, events);
    return { runId: target.id, fromVersion, version };
  });
}

/** Changes the stop order of a draft or locked run. Each branch's pickup must come before its drop-offs. */
export async function reorderStops(db: Db, organizationId: string, runId: string, stopIds: string[], expectedVersion: number, actor: Actor, reason?: string): Promise<number> {
  return db.transaction(async (tx) => {
    await editableRun(tx as Tx, organizationId, runId);
    const stops = await tx.select().from(dispatchStops).where(eq(dispatchStops.runId, runId));
    if (stopIds.length !== stops.length || new Set(stopIds).size !== stops.length || stopIds.some((id) => !stops.find((s) => s.id === id))) throw fail(400, "Send every stop of the run exactly once");
    const tasks = await runTasks(tx as Tx, runId);
    const at = (id: string) => stopIds.indexOf(id);
    for (const stop of stops.filter((s) => s.kind === "dropoff")) {
      const branchId = tasks.find((r) => r.task.id === stop.deliveryTaskId)?.task.branchId;
      const pickup = stops.find((s) => s.kind === "pickup" && s.branchId === branchId);
      if (pickup && at(pickup.id) > at(stop.id)) throw fail(409, "A drop-off can't come before its pickup");
    }
    await renumber(tx as Tx, stopIds);
    const version = await saveRun(tx as Tx, runId, expectedVersion, {});
    await saveRoute(tx as Tx, runId, "reordered", actor, reason);
    return version;
  });
}

/** Every saved shape of a run's route, oldest first. */
export async function routeVersions(db: Db, organizationId: string, runId: string) {
  await runOf(db, organizationId, runId);
  return db.select().from(dispatchRouteVersions).where(eq(dispatchRouteVersions.runId, runId)).orderBy(asc(dispatchRouteVersions.version));
}

// ---------------------------------------------------------------- scope lookups for the HTTP routes

export const getDriver = (db: Db, organizationId: string, driverId: string) => driverOf(db, organizationId, driverId);

/** The branch a delivery task belongs to, so routes can check permissions there. */
export async function taskBranchId(db: Db, organizationId: string, taskId: string): Promise<string> {
  return (await taskOf(db, organizationId, taskId)).branchId;
}

/** The branches a run picks up from. */
export async function runBranchIds(db: Db, organizationId: string, runId: string): Promise<string[]> {
  await runOf(db, organizationId, runId);
  const rows = await db.select({ branchId: dispatchStops.branchId }).from(dispatchStops).where(and(eq(dispatchStops.runId, runId), eq(dispatchStops.kind, "pickup")));
  return [...new Set(rows.map((r) => r.branchId!).filter(Boolean))];
}

export async function shiftBranchId(db: Db, organizationId: string, shiftId: string): Promise<string> {
  return (await shiftPlace(db, organizationId, shiftId)).branchId;
}

/** Whose shift it is and where. */
export async function shiftPlace(db: Db, organizationId: string, shiftId: string): Promise<{ branchId: string; driverId: string }> {
  const [shift] = await db.select({ branchId: dispatchShifts.branchId, driverId: dispatchShifts.driverId }).from(dispatchShifts).where(and(eq(dispatchShifts.id, shiftId), eq(dispatchShifts.organizationId, organizationId)));
  if (!shift) throw fail(404, "Shift not found");
  return shift;
}

/** Where the driver is working now: the open shift's branch, otherwise the home branch. */
export async function driverBranchId(db: Db, organizationId: string, driverId: string): Promise<string> {
  const driver = await driverOf(db, organizationId, driverId);
  const [shift] = await db.select({ branchId: dispatchShifts.branchId }).from(dispatchShifts).where(and(eq(dispatchShifts.driverId, driverId), ne(dispatchShifts.state, "ended")));
  return shift?.branchId ?? driver.homeBranchId;
}

/**
 * Active drivers who may pick up from a branch (home, extra branch or sharing pool), with their open shift, committed run, last GPS
 * point and the map status derived from them; `returning` marks a free driver still on the way back from a run.
 */
export async function branchDrivers(db: Db, organizationId: string, branchId: string, now = new Date()) {
  await branchOf(db, organizationId, branchId);
  const extra = db.select({ driverId: dispatchDriverBranches.driverId }).from(dispatchDriverBranches).where(eq(dispatchDriverBranches.branchId, branchId));
  const pooled = await pooledDriverIds(db, organizationId, branchId);
  const drivers = await db
    .select({ driver: dispatchDrivers, name: coreStaff.name, phone: coreStaff.phone })
    .from(dispatchDrivers)
    .innerJoin(coreStaff, eq(coreStaff.id, dispatchDrivers.staffId))
    .where(and(eq(dispatchDrivers.organizationId, organizationId), eq(dispatchDrivers.active, true), or(eq(dispatchDrivers.homeBranchId, branchId), inArray(dispatchDrivers.id, extra), ...(pooled.length ? [inArray(dispatchDrivers.id, pooled)] : []))))
    .orderBy(asc(coreStaff.name));
  const ids = drivers.map((d) => d.driver.id);
  if (!ids.length) return [];
  const shifts = await db.select().from(dispatchShifts).where(and(inArray(dispatchShifts.driverId, ids), ne(dispatchShifts.state, "ended")));
  const runs = await db.select().from(dispatchRuns).where(and(inArray(dispatchRuns.driverId, ids), inArray(dispatchRuns.state, ["locked", "active"])));
  const atPickup = runs.length
    ? await db
        .select({ runId: dispatchAssignments.runId })
        .from(dispatchAssignments)
        .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
        .where(and(inArray(dispatchAssignments.runId, runs.map((r) => r.id)), inArray(dispatchAssignments.state, ["locked", "active"]), eq(dispatchDeliveryTasks.deliveryState, "at_pickup")))
    : [];
  const locations = await db
    .selectDistinctOn([dispatchDriverLocations.driverId])
    .from(dispatchDriverLocations)
    .where(inArray(dispatchDriverLocations.driverId, ids))
    .orderBy(dispatchDriverLocations.driverId, desc(dispatchDriverLocations.recordedAt));
  // For "on the way back": each driver's last run finished within the window, and where their shift's branch is.
  const finished = await db
    .select({ driverId: dispatchRuns.driverId, at: sql<Date>`max(${dispatchRuns.completedAt})`.mapWith((v) => new Date(v)) })
    .from(dispatchRuns)
    .where(and(inArray(dispatchRuns.driverId, ids), eq(dispatchRuns.state, "completed"), sql`${dispatchRuns.completedAt} > ${new Date(now.getTime() - RETURN_WINDOW_MS)}`))
    .groupBy(dispatchRuns.driverId);
  const shiftBranches = [...new Set(shifts.map((s) => s.branchId))];
  const branchAt = shiftBranches.length
    ? await db
        .select({ branchId: coreBranchLocations.branchId, lat: coreLocations.lat, lng: coreLocations.lng })
        .from(coreBranchLocations)
        .innerJoin(coreLocations, eq(coreLocations.id, coreBranchLocations.locationId))
        .where(inArray(coreBranchLocations.branchId, shiftBranches))
    : [];
  return drivers.map(({ driver, name, phone }) => {
    const shift = shifts.find((s) => s.driverId === driver.id) ?? null;
    // An active run outranks one that's only locked.
    const mine = runs.filter((r) => r.driverId === driver.id);
    const run = mine.find((r) => r.state === "active") ?? mine[0] ?? null;
    const location = locations.find((l) => l.driverId === driver.id) ?? null;
    const status = driverStatus({ shift: shift?.state ?? null, run: run?.state ?? null, atPickup: !!run && atPickup.some((a) => a.runId === run.id), lastLocationAt: location?.recordedAt ?? null }, now);
    const home = branchAt.find((b) => b.branchId === shift?.branchId && b.lat != null && b.lng != null);
    const returning = isReturning({ status, lastRunCompletedAt: finished.find((f) => f.driverId === driver.id)?.at ?? null, location, branch: home ? { lat: home.lat!, lng: home.lng! } : null }, now);
    return { driver, name, phone, status, returning, shift, run, location: location && { lat: location.lat, lng: location.lng, heading: location.heading, recordedAt: location.recordedAt } };
  });
}
