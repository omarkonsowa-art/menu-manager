import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { newId } from "@crumb/core";
import { matchZone, priceDelivery, validLatLng, zoneProblem, type LatLng, type Zone, type ZoneRules } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { branchPoints } from "./dispatch-recommend";

const { branches, brands, dispatchDeliveryZones } = schema;

/*
 * Delivery zones and fees (Mabroom plan, Milestone 2). Each branch lists where it delivers, the fee
 * there and its minimum order. quoteDelivery() is the one place a delivery fee comes from: staff
 * order entry, the guest checkout and the public order API all call it, so they always agree.
 */

const fail = (status: 400 | 404 | 409 | 422, message: string) => Object.assign(new Error(message), { status });

export interface ZoneInput extends ZoneRules {
  nameEn: string;
  nameAr: string;
  sort?: number;
  active?: boolean;
}

export type ZoneRow = typeof dispatchDeliveryZones.$inferSelect;

const name = (v: unknown) => (typeof v === "string" ? v.trim().slice(0, 80) : "");

/** Checks a zone and returns the columns to write. */
export function cleanZone(input: Partial<ZoneInput>) {
  const nameEn = name(input.nameEn);
  const nameAr = name(input.nameAr);
  if (!nameEn || !nameAr) throw fail(400, "Give the zone a name in English and Arabic");
  const problem = zoneProblem(input);
  if (problem) throw fail(400, problem);
  if (input.sort !== undefined && !Number.isInteger(input.sort)) throw fail(400, "sort must be a whole number");
  if (input.active !== undefined && typeof input.active !== "boolean") throw fail(400, "active must be true or false");
  const radius = input.kind === "radius";
  return {
    nameEn,
    nameAr,
    kind: input.kind!,
    radiusM: radius ? input.radiusM! : null,
    polygon: radius ? null : input.polygon!.map((p) => ({ lat: p.lat, lng: p.lng })),
    deliveryFee: input.deliveryFee!,
    minOrder: input.minOrder!,
    freeOver: input.freeOver ?? null,
    sort: input.sort ?? 0,
    active: input.active ?? true,
  };
}

/** Throws 404 unless the branch belongs to the organization. */
export async function assertBranch(db: Db, organizationId: string, branchId: string) {
  const [b] = await db.select({ id: branches.id }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(and(eq(branches.id, branchId), eq(brands.organizationId, organizationId)));
  if (!b) throw fail(404, "Branch not found in this organization");
}

export async function listZones(db: Db, organizationId: string, branchId: string): Promise<ZoneRow[]> {
  await assertBranch(db, organizationId, branchId);
  return db
    .select()
    .from(dispatchDeliveryZones)
    .where(and(eq(dispatchDeliveryZones.organizationId, organizationId), eq(dispatchDeliveryZones.branchId, branchId)))
    .orderBy(asc(dispatchDeliveryZones.sort), asc(dispatchDeliveryZones.createdAt));
}

export async function getZone(db: Db, organizationId: string, zoneId: string): Promise<ZoneRow> {
  const [zone] = await db.select().from(dispatchDeliveryZones).where(and(eq(dispatchDeliveryZones.id, zoneId), eq(dispatchDeliveryZones.organizationId, organizationId)));
  if (!zone) throw fail(404, "Delivery zone not found");
  return zone;
}

export async function createZone(db: Db, organizationId: string, branchId: string, input: Partial<ZoneInput>): Promise<ZoneRow> {
  const clean = cleanZone(input);
  await assertBranch(db, organizationId, branchId);
  const [row] = await db.insert(dispatchDeliveryZones).values({ id: newId("deliveryZone"), organizationId, branchId, ...clean }).returning();
  return row!;
}

/** Replaces a zone's setup, if nobody changed it since `expectedVersion`. The branch stays the same. */
export async function updateZone(db: Db, organizationId: string, zoneId: string, input: Partial<ZoneInput>, expectedVersion: number): Promise<ZoneRow> {
  const clean = cleanZone(input);
  const [row] = await db
    .update(dispatchDeliveryZones)
    .set({ ...clean, version: sql`${dispatchDeliveryZones.version} + 1`, updatedAt: new Date() })
    .where(and(eq(dispatchDeliveryZones.id, zoneId), eq(dispatchDeliveryZones.organizationId, organizationId), eq(dispatchDeliveryZones.version, expectedVersion)))
    .returning();
  if (!row) {
    await getZone(db, organizationId, zoneId);
    throw fail(409, "Someone else changed this zone first. Refresh and try again.");
  }
  return row;
}

/**
 * Opens or closes a zone for deliveries, e.g. for the evening rush or bad weather. Only the switch
 * changes; the version moves on, so a setup edit made from an older read answers 409.
 */
export async function setZoneActive(db: Db, organizationId: string, zoneId: string, active: boolean): Promise<ZoneRow> {
  const [row] = await db
    .update(dispatchDeliveryZones)
    .set({ active, version: sql`${dispatchDeliveryZones.version} + 1`, updatedAt: new Date() })
    .where(and(eq(dispatchDeliveryZones.id, zoneId), eq(dispatchDeliveryZones.organizationId, organizationId)))
    .returning();
  if (!row) throw fail(404, "Delivery zone not found");
  return row;
}

/** Zones aren't referenced by orders (an order keeps the fee it was charged), so they can simply go. */
export async function deleteZone(db: Db, organizationId: string, zoneId: string): Promise<void> {
  await db.delete(dispatchDeliveryZones).where(and(eq(dispatchDeliveryZones.id, zoneId), eq(dispatchDeliveryZones.organizationId, organizationId)));
}

const asZone = (z: ZoneRow): Zone => ({ ...z, polygon: z.polygon ?? null });

export interface DeliveryQuote {
  /** Whether any of the branches has an active zone. False: zones aren't set up, so staff type the fee by hand. */
  hasZones: boolean;
  /** False when no active zone of the given branches covers the point. */
  deliverable: boolean;
  /** The branch that delivers: the nearest one whose zone covers the point. */
  branchId: string | null;
  zone: { id: string; nameEn: string; nameAr: string } | null;
  /** Minor units: the fee to charge (0 once the subtotal reaches the zone's free-delivery amount). */
  deliveryFee: number | null;
  minOrder: number | null;
  /** How much more the subtotal needs to reach the minimum; 0 when it does or no subtotal was sent. */
  shortBy: number;
  /** Subtotal from which delivery is free, or null. */
  freeOver: number | null;
  /** Straight line from the branch, meters, when the branch has a pin. */
  distanceM: number | null;
}

const NOT_DELIVERABLE: Omit<DeliveryQuote, "hasZones"> = { deliverable: false, branchId: null, zone: null, deliveryFee: null, minOrder: null, shortBy: 0, freeOver: null, distanceM: null };

/**
 * The delivery fee, minimum and delivering branch for a pin. `branchIds` are the branches to consider:
 * one when the branch is already chosen (staff entry, a branch's guest menu), several to find the
 * branch (a brand-wide guest menu). Branches outside the organization are ignored.
 */
export async function quoteDelivery(db: Db, organizationId: string, input: { branchIds: string[]; point: LatLng; subtotal?: number | null }): Promise<DeliveryQuote> {
  if (!validLatLng(input.point)) throw fail(400, "Send the address pin as lat and lng");
  if (input.subtotal != null && (!Number.isInteger(input.subtotal) || input.subtotal < 0)) throw fail(400, "subtotal must be whole minor units, 0 or more");
  const branchIds = [...new Set(input.branchIds)];
  if (!branchIds.length) return { hasZones: false, ...NOT_DELIVERABLE };
  const zones = (
    await db
      .select()
      .from(dispatchDeliveryZones)
      .where(and(eq(dispatchDeliveryZones.organizationId, organizationId), inArray(dispatchDeliveryZones.branchId, branchIds), eq(dispatchDeliveryZones.active, true)))
  ).map(asZone);
  if (!zones.length) return { hasZones: false, ...NOT_DELIVERABLE };
  const pins = await branchPoints(db, branchIds);
  const candidates = new Map<string, LatLng | null>([...new Set(zones.map((z) => z.branchId))].map((id) => [id, pins.get(id) ?? null]));
  const match = matchZone(zones, candidates, input.point);
  if (!match) return { hasZones: true, ...NOT_DELIVERABLE };
  const price = priceDelivery(match.zone, input.subtotal);
  return {
    hasZones: true,
    deliverable: true,
    branchId: match.branchId,
    zone: { id: match.zone.id, nameEn: match.zone.nameEn, nameAr: match.zone.nameAr },
    deliveryFee: price.deliveryFee,
    minOrder: price.minOrder,
    shortBy: price.shortBy,
    freeOver: match.zone.freeOver,
    distanceM: match.distanceM,
  };
}

/** Whether a branch has any active zone: until it has one, staff keep typing the fee by hand. */
export async function branchHasZones(db: Db, organizationId: string, branchId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: dispatchDeliveryZones.id })
    .from(dispatchDeliveryZones)
    .where(and(eq(dispatchDeliveryZones.organizationId, organizationId), eq(dispatchDeliveryZones.branchId, branchId), eq(dispatchDeliveryZones.active, true)))
    .limit(1);
  return !!row;
}

/** A brand's branches, for a brand-wide quote. */
export async function brandBranchIds(db: Db, organizationId: string, brandId: string): Promise<string[]> {
  const rows = await db.select({ id: branches.id }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(and(eq(branches.brandId, brandId), eq(brands.organizationId, organizationId)));
  return rows.map((r) => r.id);
}
