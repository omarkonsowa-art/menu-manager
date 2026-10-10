import { and, eq, isNotNull, lte } from "drizzle-orm";
import { localParts, localToInstant } from "@menu/core";
import { schema, type Db } from "@menu/db";
import { audit } from "./audit";
import { publishAvailability } from "./publish";
import type { MenuStore } from "./store";

const { branchProducts } = schema;

/**
 * Sold out "for today only". Staff often forget to switch a dish back on, so a dish marked this way
 * comes back by itself the next morning. Restaurants serve past midnight, so the day ends at 05:00
 * on the branch's own clock, not at midnight: sold out at 01:30 still means "until this morning".
 */
export const RESTOCK_HOUR = 5;

/** When a dish sold out now "for today" comes back: the next 05:00 on the branch's clock. */
export function nextRestock(now: Date, tz: string): Date {
  const { date, minutes } = localParts(now, tz);
  const day = new Date(`${date}T00:00:00Z`);
  if (minutes >= RESTOCK_HOUR * 60) day.setUTCDate(day.getUTCDate() + 1);
  return localToInstant(`${day.toISOString().slice(0, 10)}T${String(RESTOCK_HOUR).padStart(2, "0")}:00`, tz);
}

/**
 * Put back every dish whose "for today" has passed, then send each branch's availability live on
 * its own (nothing else waiting in the draft goes with it). Repeat runs are safe.
 */
export async function runDueRestocks(db: Db, store: MenuStore, now: Date = new Date()): Promise<{ branchId: string; productIds: string[] }[]> {
  const due = await db
    .update(branchProducts)
    .set({ availability: "available", soldOutUntil: null, updatedAt: now })
    .where(and(isNotNull(branchProducts.soldOutUntil), lte(branchProducts.soldOutUntil, now), eq(branchProducts.availability, "sold_out")))
    .returning({ branchId: branchProducts.branchId, productId: branchProducts.productId });
  // Someone switched it back on (or hid it) by hand in the meantime: just forget the timer.
  await db.update(branchProducts).set({ soldOutUntil: null }).where(and(isNotNull(branchProducts.soldOutUntil), lte(branchProducts.soldOutUntil, now)));
  const byBranch = new Map<string, string[]>();
  for (const r of due) byBranch.set(r.branchId, [...(byBranch.get(r.branchId) ?? []), r.productId]);
  const out: { branchId: string; productIds: string[] }[] = [];
  for (const [branchId, productIds] of byBranch) {
    const by = { actor: "system:restock", actorKind: "system" as const };
    for (const productId of productIds)
      await audit(db, { ...by, action: "update", entity: "branch_product", entityId: `${branchId}/${productId}`, before: { availability: "sold_out" }, after: { availability: "available", reason: "sold out for today only" } });
    await publishAvailability(db, store, branchId, by);
    out.push({ branchId, productIds });
  }
  return out;
}
