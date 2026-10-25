import { and, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { LatLng, MapsProvider } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { MAX_MATRIX_ELEMENTS } from "./dispatch-maps";

const { coreOrders, coreAddresses, coreLocations, coreBranchLocations, dispatchDeliveryTasks } = schema;

/**
 * The maps "snapshot" for delivery predictions: each order's branch-to-customer travel time is
 * looked up once and kept on its task, never on each console refresh. One matrix request covers
 * every task of the branch still missing it. Without live traffic, so each lookup is billed at
 * Google's lower rate; recommendations keep using free straight-line estimates.
 *
 * Tasks whose branch or customer has no coordinates are left for later (a corrected location
 * gets its lookup then). A customer's corrected point wins over the address, and applying a
 * correction clears the snapshot so it is looked up again. A failed lookup is stored as an estimate, so it isn't retried.
 * Returns how many tasks got a travel time.
 */
export async function snapshotTravel(db: Db, maps: MapsProvider, organizationId: string, branchId: string): Promise<number> {
  const [branch] = await db
    .select({ lat: coreLocations.lat, lng: coreLocations.lng })
    .from(coreBranchLocations)
    .innerJoin(coreLocations, eq(coreLocations.id, coreBranchLocations.locationId))
    .where(eq(coreBranchLocations.branchId, branchId));
  if (branch?.lat == null || branch.lng == null) return 0;
  const origin: LatLng = { lat: branch.lat, lng: branch.lng };

  const missing = await db
    .select({ id: dispatchDeliveryTasks.id, dropoffLat: dispatchDeliveryTasks.dropoffLat, dropoffLng: dispatchDeliveryTasks.dropoffLng, lat: coreAddresses.lat, lng: coreAddresses.lng })
    .from(dispatchDeliveryTasks)
    .innerJoin(coreOrders, eq(coreOrders.id, dispatchDeliveryTasks.orderId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(
      and(
        eq(dispatchDeliveryTasks.organizationId, organizationId),
        eq(dispatchDeliveryTasks.branchId, branchId),
        inArray(dispatchDeliveryTasks.deliveryState, ["planning", "assigned", "at_pickup"]),
        isNull(dispatchDeliveryTasks.travelSource),
        or(and(isNotNull(dispatchDeliveryTasks.dropoffLat), isNotNull(dispatchDeliveryTasks.dropoffLng)), and(isNotNull(coreAddresses.lat), isNotNull(coreAddresses.lng))),
      ),
    )
    .limit(MAX_MATRIX_ELEMENTS);
  if (!missing.length) return 0;

  const [row] = await maps.travelMatrix([origin], missing.map((t) => (t.dropoffLat != null && t.dropoffLng != null ? { lat: t.dropoffLat, lng: t.dropoffLng } : { lat: t.lat!, lng: t.lng! })), "motorbike", { traffic: false });
  let saved = 0;
  for (const [i, t] of missing.entries()) {
    const travel = row?.[i];
    if (!travel) continue;
    // Only fills a gap: a concurrent refresh that already saved one wins. Not a dispatcher change, so no version bump.
    await db
      .update(dispatchDeliveryTasks)
      .set({ travelSeconds: travel.seconds, travelSource: travel.source })
      .where(and(eq(dispatchDeliveryTasks.id, t.id), isNull(dispatchDeliveryTasks.travelSource)));
    saved++;
  }
  return saved;
}

/** Minutes of travel to use in a task's prediction: its snapshot when there is one, else the branch's flat setting. */
export const travelMinutes = (t: { travelSeconds: number | null }, flatMinutes: number) => (t.travelSeconds != null ? t.travelSeconds / 60 : flatMinutes);
