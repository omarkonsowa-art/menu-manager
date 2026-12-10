import { and, eq, sql } from "drizzle-orm";
import { newId, type CrumbEvent } from "@crumb/core";
import { schema, type Db } from "@menu/db";

const { loyaltyPrograms, loyaltyEntries, coreOrders } = schema;

/*
 * Crumb Loyalty: guests earn points on their orders, matched by phone through Core customers, so
 * phone and WhatsApp orders count as much as app orders. Points land when an order is delivered (or
 * its source reports it completed) and come back off when it's cancelled. Every change is a row in
 * loyalty.entries; a guest's balance is their sum. Loyalty only reads Core: it reacts to Core and
 * Dispatch events as they're recorded (recordEvents), in the same transaction.
 */

export type LoyaltyProgram = typeof loyaltyPrograms.$inferSelect;

/** Points an order earns: per whole pound of food after discounts, never the delivery fee. */
export function pointsFor(program: Pick<LoyaltyProgram, "earnPerUnit">, order: { subtotal: number; discount: number }): number {
  const food = Math.max(0, order.subtotal - order.discount);
  return Math.floor(food / 100) * Math.max(0, program.earnPerUnit);
}

/** When points earned at `from` lapse, or null when the program's points never do. */
export function expiryOf(program: Pick<LoyaltyProgram, "expiryMonths">, from: Date): Date | null {
  if (program.expiryMonths == null) return null;
  const at = new Date(from);
  at.setUTCMonth(at.getUTCMonth() + program.expiryMonths);
  return at;
}

export async function programOf(db: Db, organizationId: string): Promise<LoyaltyProgram | null> {
  const [row] = await db.select().from(loyaltyPrograms).where(eq(loyaltyPrograms.organizationId, organizationId));
  return row ?? null;
}

/**
 * Credits an order's points to its customer, once. Nothing happens when the organization has no
 * running program, the order has no customer or was cancelled, or it already earned.
 */
export async function earnForOrder(db: Db, orderId: string, now = new Date()): Promise<number> {
  const [order] = await db.select().from(coreOrders).where(eq(coreOrders.id, orderId));
  if (!order?.customerId || order.commercialState === "cancelled") return 0;
  const program = await programOf(db, order.organizationId);
  if (!program?.enabled) return 0;
  const points = pointsFor(program, order);
  if (points <= 0) return 0;
  const inserted = await db
    .insert(loyaltyEntries)
    .values({ id: newId("loyaltyEntry"), organizationId: order.organizationId, customerId: order.customerId, orderId, kind: "earn", points, expiresAt: expiryOf(program, now), actorKind: "system", actorId: "loyalty", createdAt: now })
    .onConflictDoNothing()
    .returning({ id: loyaltyEntries.id });
  return inserted.length ? points : 0;
}

/** Takes an order's earned points back off when it's cancelled, once. The balance may dip below zero if they were spent. */
export async function reverseForOrder(db: Db, orderId: string, reason: string | null, now = new Date()): Promise<number> {
  const [earned] = await db.select().from(loyaltyEntries).where(and(eq(loyaltyEntries.orderId, orderId), eq(loyaltyEntries.kind, "earn")));
  if (!earned) return 0;
  const inserted = await db
    .insert(loyaltyEntries)
    .values({ id: newId("loyaltyEntry"), organizationId: earned.organizationId, customerId: earned.customerId, orderId, kind: "reverse", points: -earned.points, reason, actorKind: "system", actorId: "loyalty", createdAt: now })
    .onConflictDoNothing()
    .returning({ id: loyaltyEntries.id });
  return inserted.length ? earned.points : 0;
}

/** A customer's points right now. */
export async function balanceOf(db: Db, customerId: string): Promise<number> {
  const [row] = await db.select({ points: sql<number>`coalesce(sum(${loyaltyEntries.points}), 0)::int` }).from(loyaltyEntries).where(eq(loyaltyEntries.customerId, customerId));
  return row?.points ?? 0;
}

/**
 * Loyalty's reaction to recorded events: a delivered order or one its source reports completed
 * earns; a cancelled one gives its points back. Other events are ignored without touching the database.
 */
export async function onLoyaltyEvents(db: Db, events: CrumbEvent[]): Promise<void> {
  for (const e of events) {
    const after = (e.after ?? {}) as { outcome?: string; state?: string };
    const at = new Date(e.occurredAt);
    if (e.type === "DELIVERY_COMPLETED" && after.outcome === "delivered") await earnForOrder(db, e.entityId, at);
    else if ((e.type === "ORDER_CREATED" || e.type === "ORDER_UPDATED") && after.state === "completed") await earnForOrder(db, e.entityId, at);
    else if (e.type === "ORDER_CANCELLED") await reverseForOrder(db, e.entityId, e.reason ?? "Order cancelled", at);
  }
}
