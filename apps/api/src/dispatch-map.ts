import { and, asc, eq, inArray } from "drizzle-orm";
import type { Point } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { branchPoints } from "./dispatch-recommend";
import { dropoffPoint } from "./dispatch-track";

const { coreAddresses, coreOrders, dispatchAssignments, dispatchDeliveryTasks, dispatchRuns, dispatchStops } = schema;

const OPEN = ["planning", "assigned", "at_pickup", "picked_up", "at_customer"] as const;
const LIVE = ["proposed", "soft", "locked", "active"] as const;

export interface MapStop {
  kind: "pickup" | "dropoff";
  /** The branch for a pickup, the delivery task for a drop-off. */
  id: string;
  done: boolean;
}

/**
 * What the Dispatcher Console draws on its map for a branch (vault: specs/Crumb Dispatch console
 * layout, section 5): where the branches are, where each open order goes, and the runs carrying the
 * branch's orders with their stops in order. A draft run is Crumb's or a dispatcher's plan the driver
 * hasn't been given (drawn dashed); locked and active runs are commitments (drawn solid).
 * Drop-offs of other branches' orders on a shared run stay off this branch's map.
 */
export async function branchMap(db: Db, organizationId: string, branchId: string) {
  const rows = await db
    .select({ id: dispatchDeliveryTasks.id, dropoffLat: dispatchDeliveryTasks.dropoffLat, dropoffLng: dispatchDeliveryTasks.dropoffLng, lat: coreAddresses.lat, lng: coreAddresses.lng })
    .from(dispatchDeliveryTasks)
    .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(and(eq(dispatchDeliveryTasks.organizationId, organizationId), eq(dispatchDeliveryTasks.branchId, branchId), inArray(dispatchDeliveryTasks.deliveryState, [...OPEN])));
  const tasks = rows.flatMap((r) => {
    const point = dropoffPoint(r, r);
    return point ? [{ id: r.id, point }] : [];
  });
  const ours = new Set(rows.map((r) => r.id));

  const assigned = ours.size ? await db.select({ runId: dispatchAssignments.runId }).from(dispatchAssignments).where(and(inArray(dispatchAssignments.deliveryTaskId, [...ours]), inArray(dispatchAssignments.state, [...LIVE]))) : [];
  const runIds = [...new Set(assigned.map((a) => a.runId))];
  const runRows = runIds.length ? await db.select({ id: dispatchRuns.id, driverId: dispatchRuns.driverId, state: dispatchRuns.state }).from(dispatchRuns).where(and(inArray(dispatchRuns.id, runIds), inArray(dispatchRuns.state, ["draft", "locked", "active"]))) : [];
  const stops = runRows.length ? await db.select().from(dispatchStops).where(inArray(dispatchStops.runId, runRows.map((r) => r.id))).orderBy(asc(dispatchStops.runId), asc(dispatchStops.sequence)) : [];

  const runs = runRows
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((r) => ({
      id: r.id,
      driverId: r.driverId,
      state: r.state as "draft" | "locked" | "active",
      stops: stops
        .filter((s) => s.runId === r.id && (s.kind === "pickup" ? !!s.branchId : !!s.deliveryTaskId && ours.has(s.deliveryTaskId)))
        .map((s): MapStop => ({ kind: s.kind, id: (s.kind === "pickup" ? s.branchId : s.deliveryTaskId)!, done: !!s.completedAt })),
    }));

  const branchIds = [branchId, ...runs.flatMap((r) => r.stops.filter((s) => s.kind === "pickup").map((s) => s.id))];
  const points = await branchPoints(db, branchIds);
  const branches: { id: string; point: Point }[] = [...points].map(([id, point]) => ({ id, point }));
  return { branches, tasks, runs };
}
