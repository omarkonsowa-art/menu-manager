import { and, eq } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { branchDrivers } from "./dispatch";
import { branchPoints } from "./dispatch-recommend";

const { coreOrders } = schema;

/** What a new branch still needs before dispatching from it works end to end. */
export interface BranchSetup {
  /** The branch is pinned on the map, so routes and travel times can start from it. */
  location: boolean;
  /** An order has arrived from the branch's order source. */
  orders: boolean;
  /** At least one driver works from the branch. */
  drivers: boolean;
}

/**
 * The new-branch checklist in Live Details (vault: specs/Crumb Dispatch console layout, section 15).
 * Delivery zones join it once branches have them.
 */
export async function branchSetup(db: Db, organizationId: string, branchId: string, now = new Date()): Promise<BranchSetup> {
  const [order] = await db.select({ id: coreOrders.id }).from(coreOrders).where(and(eq(coreOrders.organizationId, organizationId), eq(coreOrders.branchId, branchId))).limit(1);
  return {
    location: (await branchPoints(db, [branchId])).has(branchId),
    orders: !!order,
    drivers: (await branchDrivers(db, organizationId, branchId, now)).length > 0,
  };
}
