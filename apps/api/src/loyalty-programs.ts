import { and, asc, eq, inArray } from "drizzle-orm";
import { newId } from "@crumb/core";
import { schema, type Db } from "@menu/db";

const { loyaltyPrograms, loyaltyProgramBrands, brands, branches, coreOrders } = schema;

/*
 * Loyalty programs (Omar, Dec 2026: "full, but keep an option to combine brands"). Each brand earns
 * in its own program: its own settings, rewards, badges, challenges, experiments and guest balances.
 * A program is a group of brands, so combining brands later only means pointing them at the same
 * program. Everything in loyalty.* is keyed by program; Core customers stay per organization, so a
 * guest of two brands has two separate member rows.
 */

export interface Program {
  id: string;
  organizationId: string;
  name: string;
  brandIds: string[];
}

/** The program a brand earns in, made on first use (named after the brand). Null for an unknown brand. */
export async function programForBrand(db: Db, brandId: string): Promise<string | null> {
  const [found] = await db.select({ programId: loyaltyProgramBrands.programId }).from(loyaltyProgramBrands).where(eq(loyaltyProgramBrands.brandId, brandId));
  if (found) return found.programId;
  const [brand] = await db.select({ organizationId: brands.organizationId, name: brands.nameEn }).from(brands).where(eq(brands.id, brandId));
  if (!brand) return null;
  const id = newId("loyaltyProgram");
  await db.insert(loyaltyPrograms).values({ id, organizationId: brand.organizationId, name: brand.name });
  const linked = await db.insert(loyaltyProgramBrands).values({ brandId, programId: id }).onConflictDoNothing().returning();
  if (linked.length) return id;
  // Another request linked the brand first: use theirs and drop ours.
  await db.delete(loyaltyPrograms).where(eq(loyaltyPrograms.id, id));
  const [again] = await db.select({ programId: loyaltyProgramBrands.programId }).from(loyaltyProgramBrands).where(eq(loyaltyProgramBrands.brandId, brandId));
  return again?.programId ?? null;
}

/** The program an order earns in: its branch's brand's. */
export async function programForOrder(db: Db, orderId: string): Promise<string | null> {
  const [row] = await db.select({ brandId: branches.brandId }).from(coreOrders).innerJoin(branches, eq(branches.id, coreOrders.branchId)).where(eq(coreOrders.id, orderId));
  return row ? programForBrand(db, row.brandId) : null;
}

/** Every brand's program in an organization (making the missing ones), oldest brand first. */
export async function orgPrograms(db: Db, organizationId: string): Promise<Program[]> {
  const all = await db.select({ id: brands.id }).from(brands).where(eq(brands.organizationId, organizationId)).orderBy(asc(brands.createdAt), asc(brands.id));
  for (const b of all) await programForBrand(db, b.id);
  const rows = await db.select().from(loyaltyPrograms).where(eq(loyaltyPrograms.organizationId, organizationId)).orderBy(asc(loyaltyPrograms.createdAt), asc(loyaltyPrograms.id));
  const links = rows.length ? await db.select().from(loyaltyProgramBrands).where(inArray(loyaltyProgramBrands.programId, rows.map((r) => r.id))) : [];
  const order = new Map(all.map((b, i) => [b.id, i]));
  return rows
    .map((r) => ({ id: r.id, organizationId: r.organizationId, name: r.name, brandIds: links.filter((l) => l.programId === r.id).map((l) => l.brandId).sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0)) }))
    .filter((p) => p.brandIds.length)
    .sort((a, b) => (order.get(a.brandIds[0]!) ?? 0) - (order.get(b.brandIds[0]!) ?? 0));
}

/** A program of this organization, or null. */
export async function orgProgram(db: Db, organizationId: string, programId: string): Promise<Program | null> {
  const [row] = await db.select().from(loyaltyPrograms).where(and(eq(loyaltyPrograms.id, programId), eq(loyaltyPrograms.organizationId, organizationId)));
  if (!row) return null;
  const links = await db.select({ brandId: loyaltyProgramBrands.brandId }).from(loyaltyProgramBrands).where(eq(loyaltyProgramBrands.programId, programId));
  return { id: row.id, organizationId: row.organizationId, name: row.name, brandIds: links.map((l) => l.brandId) };
}

/** The brands that earn in a program. */
export async function programBrandIds(db: Db, programId: string): Promise<string[]> {
  const links = await db.select({ brandId: loyaltyProgramBrands.brandId }).from(loyaltyProgramBrands).where(eq(loyaltyProgramBrands.programId, programId));
  return links.map((l) => l.brandId);
}

/** The organization a program belongs to. */
export async function programOrg(db: Db, programId: string): Promise<string | null> {
  const [row] = await db.select({ organizationId: loyaltyPrograms.organizationId }).from(loyaltyPrograms).where(eq(loyaltyPrograms.id, programId));
  return row?.organizationId ?? null;
}

/** Core orders of a program's brands (by the order's branch), for reports over all orders. */
export function programOrders(db: Db, programId: string) {
  return inArray(
    coreOrders.branchId,
    db.select({ id: branches.id }).from(branches).innerJoin(loyaltyProgramBrands, eq(loyaltyProgramBrands.brandId, branches.brandId)).where(eq(loyaltyProgramBrands.programId, programId)),
  );
}
