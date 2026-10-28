import { and, asc, eq, gte, inArray, or } from "drizzle-orm";
import type { Actor } from "@crumb/core";
import type { DeliveryAction, DeliveryState, ExceptionCategory } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { taskAction } from "./dispatch";
import type { DriverRow } from "./dispatch-driver";
import { exceptionSubject, openException, type ExceptionInput } from "./dispatch-exceptions";
import { pinNeeded } from "./dispatch-pin";

const { branches, coreAddresses, coreBranchLocations, coreCustomers, coreLocations, coreOrders, dispatchAssignments, dispatchDeliveryTasks, dispatchDriverOperations, dispatchRuns, dispatchStops } = schema;
const fail = (status: 400 | 404, message: string) => Object.assign(new Error(message), { status });

/*
 * A driver's runs as the driver app shows them (Driver App PRD sections 14 to 42). Only locked
 * and active runs: a draft run is the dispatcher's plan (soft assignments) and never reaches the
 * driver (section 120, decisions 6 and 7). Each stop carries only what that stop needs: the
 * branch to pick up from, or the one customer to deliver to (section 27). No order history, no
 * other customers, and never the delivery PIN itself.
 */

/** What a driver may do to an order on their own run. Failing a delivery goes through an issue report. */
export const DRIVER_TASK_ACTIONS = ["ARRIVE_PICKUP", "PICK_UP", "ARRIVE_CUSTOMER", "COMPLETE_DELIVERY"] as const satisfies readonly DeliveryAction[];
export type DriverTaskAction = (typeof DRIVER_TASK_ACTIONS)[number];

export interface DriverTask {
  id: string;
  version: number;
  state: DeliveryState;
  orderRef: string;
}

export interface DriverStop {
  id: string;
  sequence: number;
  kind: "pickup" | "dropoff";
  arrivedAt: Date | null;
  completedAt: Date | null;
  /** Pickup stops: the branch, and the run's orders collected there. */
  branch?: { id: string; nameEn: string; nameAr: string; address: string | null; lat: number | null; lng: number | null };
  tasks?: DriverTask[];
  /** Drop-off stops: the one order and its customer. */
  task?: DriverTask & { codAmount: number; paymentType: string | null; total: number; pinNeeded: boolean; notes: string | null };
  customer?: { name: string | null; phone: string | null };
  address?: { text: string | null; area: string | null; notes: string | null; lat: number | null; lng: number | null; instructions: NonNullable<(typeof dispatchDeliveryTasks.$inferSelect)["instructions"]> };
}

export interface DriverRun {
  id: string;
  state: "locked" | "active";
  version: number;
  stops: DriverStop[];
}

/** The driver's committed runs, the one under way first. */
export async function driverRuns(db: Db, driver: DriverRow): Promise<DriverRun[]> {
  const runs = await db
    .select()
    .from(dispatchRuns)
    .where(and(eq(dispatchRuns.driverId, driver.id), inArray(dispatchRuns.state, ["locked", "active"])))
    .orderBy(asc(dispatchRuns.createdAt));
  if (!runs.length) return [];
  const runIds = runs.map((r) => r.id);
  const stops = await db.select().from(dispatchStops).where(inArray(dispatchStops.runId, runIds)).orderBy(asc(dispatchStops.sequence));
  // Committed assignments only: a soft one on a locked run would be a plan, not the driver's work.
  const tasks = await db
    .select({ runId: dispatchAssignments.runId, task: dispatchDeliveryTasks, order: coreOrders, customer: { name: coreCustomers.name, phone: coreCustomers.phone }, address: coreAddresses })
    .from(dispatchAssignments)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
    .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
    .leftJoin(coreCustomers, eq(coreCustomers.id, coreOrders.customerId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(and(inArray(dispatchAssignments.runId, runIds), eq(dispatchAssignments.driverId, driver.id), inArray(dispatchAssignments.state, ["locked", "active", "completed"])));
  const branchIds = [...new Set(stops.flatMap((s) => (s.branchId ? [s.branchId] : [])))];
  const places = branchIds.length
    ? await db
        .select({ id: branches.id, nameEn: branches.nameEn, nameAr: branches.nameAr, address: coreLocations.address, lat: coreLocations.lat, lng: coreLocations.lng })
        .from(branches)
        .leftJoin(coreBranchLocations, eq(coreBranchLocations.branchId, branches.id))
        .leftJoin(coreLocations, eq(coreLocations.id, coreBranchLocations.locationId))
        .where(inArray(branches.id, branchIds))
    : [];

  const brief = (t: (typeof tasks)[number]): DriverTask => ({ id: t.task.id, version: t.task.version, state: t.task.deliveryState, orderRef: t.order.externalRef });
  return runs.map((run) => {
    const mine = tasks.filter((t) => t.runId === run.id);
    const out: DriverStop[] = [];
    for (const s of stops.filter((x) => x.runId === run.id)) {
      const base = { id: s.id, sequence: s.sequence, kind: s.kind, arrivedAt: s.arrivedAt, completedAt: s.completedAt };
      if (s.kind === "pickup") {
        const here = mine.filter((t) => t.task.branchId === s.branchId);
        if (!here.length) continue;
        const b = places.find((p) => p.id === s.branchId);
        out.push({ ...base, branch: b && { id: b.id, nameEn: b.nameEn, nameAr: b.nameAr, address: b.address, lat: b.lat, lng: b.lng }, tasks: here.map(brief) });
        continue;
      }
      const t = mine.find((x) => x.task.id === s.deliveryTaskId);
      if (!t) continue;
      out.push({
        ...base,
        task: { ...brief(t), codAmount: t.task.codAmount, paymentType: t.order.paymentType, total: t.order.total, pinNeeded: pinNeeded(t.task), notes: t.order.notes },
        customer: { name: t.customer?.name ?? null, phone: t.customer?.phone ?? null },
        address: {
          text: t.address?.text ?? null,
          area: t.address?.area ?? null,
          notes: t.address?.notes ?? null,
          lat: t.task.dropoffLat ?? t.address?.lat ?? null,
          lng: t.task.dropoffLng ?? t.address?.lng ?? null,
          instructions: t.task.instructions ?? {},
        },
      });
    }
    return { id: run.id, state: run.state as DriverRun["state"], version: run.version, stops: out };
  });
}

/**
 * One of the driver's own steps on an order of theirs (arrived, picked up, delivered). Anything
 * that isn't on one of their committed runs is "not found", so a driver can't probe other orders.
 * The order's version isn't the driver's to know: a kitchen marking it ready mustn't make a step
 * taken offline fail. Whether the step still fits is the state machine's and the run's call.
 */
export async function driverTaskAction(db: Db, driver: DriverRow, taskId: string, action: DriverTaskAction, pin?: unknown, at?: Date) {
  const [mine] = await db
    .select({ branchId: dispatchDeliveryTasks.branchId, version: dispatchDeliveryTasks.version })
    .from(dispatchAssignments)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
    .where(and(eq(dispatchAssignments.deliveryTaskId, taskId), eq(dispatchAssignments.driverId, driver.id), inArray(dispatchAssignments.state, ["locked", "active"])));
  if (!mine) throw fail(404, "This order isn't on your run");
  const actor: Actor = { kind: "staff", id: driver.staffId };
  const result = await taskAction(db, driver.organizationId, taskId, action, mine.version, actor, undefined, pin, at);
  return { ...result, branchId: mine.branchId };
}

/** A step that reaches Crumb this long after the driver took it was taken offline. */
export const OFFLINE_AFTER_MS = 60_000;

export interface StepAnswer {
  status: 200 | 202 | 404 | 409 | 422;
  body: Record<string, unknown>;
  /** Where it happened, for the live updates; null when nothing changed. */
  branchId: string | null;
}

/**
 * A driver step with its operation id (sections 72 to 76): sent twice, it happens once and the
 * second send gets the first answer. A step taken offline that no longer fits (the order was
 * moved, cancelled or already moved on meanwhile) isn't dropped: it opens an offline_conflict
 * exception for the dispatcher and answers 202 with `conflict`, so the app stops resending it.
 */
export async function driverStep(db: Db, driver: DriverRow, taskId: string, action: DriverTaskAction, op: { id: string; at: Date }, pin?: unknown): Promise<StepAnswer> {
  const seen = async (): Promise<StepAnswer | null> => {
    const [row] = await db.select().from(dispatchDriverOperations).where(and(eq(dispatchDriverOperations.driverId, driver.id), eq(dispatchDriverOperations.opId, op.id)));
    return row ? { status: row.status as StepAnswer["status"], body: { ...row.response, replayed: true }, branchId: null } : null;
  };
  const before = await seen();
  if (before) return before;

  let answer: StepAnswer;
  try {
    const done = await driverTaskAction(db, driver, taskId, action, pin, op.at);
    answer = { status: 200, body: { state: done.state, version: done.version }, branchId: done.branchId };
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (status !== 404 && status !== 409 && status !== 422) throw err;
    // A twin of this request may have just done it.
    const twin = await seen();
    if (twin) return twin;
    const offline = Date.now() - op.at.getTime() > OFFLINE_AFTER_MS;
    const conflict = offline && status !== 422 ? await offlineConflict(db, driver, taskId, action, op.at) : null;
    answer = conflict
      ? { status: 202, body: { applied: false, conflict: true, error: (err as Error).message }, branchId: conflict.branchId }
      : { status: status as 404 | 409 | 422, body: { error: (err as Error).message }, branchId: null };
  }
  const [kept] = await db
    .insert(dispatchDriverOperations)
    .values({ driverId: driver.id, opId: op.id, deliveryTaskId: answer.status === 404 && !answer.branchId ? null : taskId, action, occurredAt: op.at, status: answer.status, response: answer.body })
    .onConflictDoNothing()
    .returning({ id: dispatchDriverOperations.id });
  if (!kept) return (await seen())!;
  return answer;
}

/** Puts a step that came back from offline too late on the dispatcher's board, about this driver. Only for orders that were once theirs. */
async function offlineConflict(db: Db, driver: DriverRow, taskId: string, action: DriverTaskAction, at: Date) {
  const [once] = await db.select({ id: dispatchAssignments.id }).from(dispatchAssignments).where(and(eq(dispatchAssignments.deliveryTaskId, taskId), eq(dispatchAssignments.driverId, driver.id)));
  if (!once) return null;
  const input: ExceptionInput = { category: "offline_conflict", deliveryTaskId: taskId, driverId: driver.id, details: `${action} at ${at.toISOString()}` };
  const { exception } = await openException(db, driver.organizationId, input, await exceptionSubject(db, driver.organizationId, input), { kind: "staff", id: driver.staffId });
  return { branchId: exception.branchId };
}

/*
 * Problems the driver reports (sections 48 to 57): one tap on a fixed reason, an optional note,
 * and the dispatcher gets a structured exception on the board. The driver never resolves it.
 */

/** Reasons about one order on the driver's run, and the exception each one opens. */
export const ORDER_ISSUES = {
  not_ready: "kitchen_delay",
  customer_unreachable: "customer_unreachable",
  wrong_location: "wrong_address",
  payment_problem: "payment_failure",
  order_damaged: "order_damaged",
} as const satisfies Record<string, ExceptionCategory>;

/** Reasons about the driver themselves. Both stop new work for them until a dispatcher acts. */
export const DRIVER_ISSUES = {
  vehicle_problem: { category: "driver_breakdown", note: "Vehicle problem" },
  accident: { category: "driver_breakdown", note: "Accident or safety problem" },
} as const satisfies Record<string, { category: ExceptionCategory; note: string }>;

export type DriverIssue = keyof typeof ORDER_ISSUES | keyof typeof DRIVER_ISSUES;
export const isDriverIssue = (v: unknown): v is DriverIssue => typeof v === "string" && (Object.hasOwn(ORDER_ISSUES, v) || Object.hasOwn(DRIVER_ISSUES, v));

/** Opens (or finds, when it's already open) the exception for a driver's report. Order reasons only for the driver's own orders. */
export async function reportDriverIssue(db: Db, driver: DriverRow, issue: DriverIssue, deliveryTaskId: string | undefined, note: string | undefined) {
  const actor: Actor = { kind: "staff", id: driver.staffId };
  if (issue in ORDER_ISSUES) {
    if (!deliveryTaskId) throw fail(400, "Say which order (deliveryTaskId)");
    const [mine] = await db
      .select({ id: dispatchAssignments.id })
      .from(dispatchAssignments)
      .where(and(eq(dispatchAssignments.deliveryTaskId, deliveryTaskId), eq(dispatchAssignments.driverId, driver.id), inArray(dispatchAssignments.state, ["locked", "active"])));
    if (!mine) throw fail(404, "This order isn't on your run");
    const input: ExceptionInput = { category: ORDER_ISSUES[issue as keyof typeof ORDER_ISSUES], deliveryTaskId, details: note };
    return openException(db, driver.organizationId, input, await exceptionSubject(db, driver.organizationId, input), actor);
  }
  const d = DRIVER_ISSUES[issue as keyof typeof DRIVER_ISSUES];
  const input: ExceptionInput = { category: d.category, driverId: driver.id, details: note ? `${d.note}: ${note}` : d.note };
  return openException(db, driver.organizationId, input, await exceptionSubject(db, driver.organizationId, input), actor);
}

/**
 * Drivers to tell about a change to these orders (for their live topic): whoever carries them on
 * a committed run now, and whoever's committed assignment ended since the change began (taken off,
 * moved, cancelled, delivered). The message is only "changed": the app reloads its own runs.
 */
export async function driversOfTasks(db: Db, taskIds: string[], since: Date): Promise<string[]> {
  if (!taskIds.length) return [];
  const rows = await db
    .selectDistinct({ driverId: dispatchAssignments.driverId })
    .from(dispatchAssignments)
    .where(
      and(
        inArray(dispatchAssignments.deliveryTaskId, taskIds),
        or(inArray(dispatchAssignments.state, ["locked", "active"]), and(inArray(dispatchAssignments.state, ["completed", "cancelled", "superseded"]), gte(dispatchAssignments.updatedAt, new Date(since.getTime() - 1000)))),
      ),
    );
  return rows.map((r) => r.driverId);
}
