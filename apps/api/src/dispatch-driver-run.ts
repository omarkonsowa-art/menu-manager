import { and, asc, eq, inArray } from "drizzle-orm";
import type { Actor } from "@crumb/core";
import type { DeliveryAction, DeliveryState } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { taskAction } from "./dispatch";
import type { DriverRow } from "./dispatch-driver";
import { pinNeeded } from "./dispatch-pin";

const { branches, coreAddresses, coreBranchLocations, coreCustomers, coreLocations, coreOrders, dispatchAssignments, dispatchDeliveryTasks, dispatchRuns, dispatchStops } = schema;
const fail = (status: 404, message: string) => Object.assign(new Error(message), { status });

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
 */
export async function driverTaskAction(db: Db, driver: DriverRow, taskId: string, action: DriverTaskAction, expectedVersion: number, pin?: unknown) {
  const [mine] = await db
    .select({ branchId: dispatchDeliveryTasks.branchId })
    .from(dispatchAssignments)
    .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
    .where(and(eq(dispatchAssignments.deliveryTaskId, taskId), eq(dispatchAssignments.driverId, driver.id), inArray(dispatchAssignments.state, ["locked", "active"])));
  if (!mine) throw fail(404, "This order isn't on your run");
  const actor: Actor = { kind: "staff", id: driver.staffId };
  const result = await taskAction(db, driver.organizationId, taskId, action, expectedVersion, actor, undefined, pin);
  return { ...result, branchId: mine.branchId };
}
