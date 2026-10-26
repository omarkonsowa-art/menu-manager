import { and, eq, inArray } from "drizzle-orm";
import { newId, type StaffMember } from "@crumb/core";
import { schema, type Db } from "@menu/db";

const { branches, brands, coreStaff, coreStaffBranches } = schema;

const fail = (status: 400 | 404, message: string) => Object.assign(new Error(message), { status });

export interface StaffInput {
  name: string;
  phone?: string | null;
  /** Branches the person works at. */
  branchIds?: string[];
}

/**
 * Adds someone who works for the organization to Core's one Staff identity. Modules attach their own
 * records to the id (a Dispatch driver, later a cook); a dashboard account stays optional. Pass a
 * transaction to create the staff member together with the module's record.
 */
export async function createStaff(db: Db, organizationId: string, input: StaffInput): Promise<StaffMember> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 120) throw fail(400, "Give the staff member a name of up to 120 characters");
  const phone = typeof input.phone === "string" && input.phone.trim() ? input.phone.trim().slice(0, 40) : null;
  const branchIds = [...new Set(input.branchIds ?? [])];
  if (branchIds.length) {
    const found = await db.select({ id: branches.id }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(and(inArray(branches.id, branchIds), eq(brands.organizationId, organizationId)));
    if (found.length !== branchIds.length) throw fail(404, "Branch not found in this organization");
  }
  const id = newId("staff");
  await db.insert(coreStaff).values({ id, organizationId, name, phone });
  if (branchIds.length) await db.insert(coreStaffBranches).values(branchIds.map((branchId) => ({ staffId: id, branchId })));
  return { id, organizationId, userId: null, name, phone, branchIds, status: "active" };
}
