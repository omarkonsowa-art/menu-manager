import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { branchDrivers } from "./dispatch";

const { coreOrders, dispatchAssignments, dispatchDeliveryTasks } = schema;

/** The longest look back for "today": a day and a half covers any time zone's midnight. */
const MAX_WINDOW_MS = 36 * 3600_000;

export interface DriverDay {
  driverId: string;
  delivered: number;
  /** Average minutes from the order being placed to the customer having it; null with no deliveries. */
  avgMinutes: number | null;
  /** Share of deliveries with an SLA target that arrived by it, in percent; null when none had one. */
  onTimePct: number | null;
}

/**
 * Each of the branch's drivers' day so far, for the Drivers page (vault: specs/Crumb Dispatch console
 * layout, section 13): orders delivered since `since` (the dispatcher's local midnight), how long the
 * customers waited on average, and how many arrived inside the SLA. Deliveries at every branch count,
 * since it's the driver's day.
 */
export async function driverDays(db: Db, organizationId: string, branchId: string, since: Date, now = new Date()): Promise<DriverDay[]> {
  const from = new Date(Math.max(since.getTime(), now.getTime() - MAX_WINDOW_MS));
  const drivers = await branchDrivers(db, organizationId, branchId, now);
  const ids = drivers.map((d) => d.driver.id);
  const rows = ids.length
    ? await db
        .select({ driverId: dispatchAssignments.driverId, placedAt: coreOrders.placedAt, deliveredAt: dispatchDeliveryTasks.deliveredAt, slaTargetAt: dispatchDeliveryTasks.slaTargetAt })
        .from(dispatchAssignments)
        .innerJoin(dispatchDeliveryTasks, eq(dispatchDeliveryTasks.id, dispatchAssignments.deliveryTaskId))
        .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
        .where(
          and(
            eq(dispatchAssignments.organizationId, organizationId),
            inArray(dispatchAssignments.driverId, ids),
            eq(dispatchAssignments.state, "completed"),
            eq(dispatchDeliveryTasks.deliveryState, "delivered"),
            isNotNull(dispatchDeliveryTasks.deliveredAt),
            gte(dispatchDeliveryTasks.deliveredAt, from),
          ),
        )
    : [];
  return ids.map((driverId) => {
    const mine = rows.filter((r) => r.driverId === driverId);
    const minutes = mine.map((r) => (r.deliveredAt!.getTime() - r.placedAt.getTime()) / 60_000);
    const targeted = mine.filter((r) => r.slaTargetAt);
    return {
      driverId,
      delivered: mine.length,
      avgMinutes: minutes.length ? Math.round(minutes.reduce((a, b) => a + b, 0) / minutes.length) : null,
      onTimePct: targeted.length ? Math.round((100 * targeted.filter((r) => r.deliveredAt! <= r.slaTargetAt!).length) / targeted.length) : null,
    };
  });
}
