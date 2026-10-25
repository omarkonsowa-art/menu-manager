import { and, eq, sql } from "drizzle-orm";
import { PIN_MAX_ATTEMPTS, isTerminal, DELIVERY, newDeliveryPin, pinMatches, pinRuleApplies } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { settingValues } from "./dispatch-fleet";

const { coreOrders, dispatchDeliveryTasks } = schema;
const fail = (status: 400 | 404 | 409 | 422, message: string) => Object.assign(new Error(message), { status });

type Task = typeof dispatchDeliveryTasks.$inferSelect;

/**
 * The delivery PIN (Customer PRD sections 28, 29, 80 and 85). The branch's rule decides at pickup
 * whether an order needs one; a dispatcher can ask for one on any open order, or waive it when the
 * customer can't find theirs. The driver types it to complete the delivery.
 */

/** At pickup: a PIN for the order when the branch's rule asks for one and nobody set or waived it. */
export async function pinAtPickup(db: Db, task: Task): Promise<string | null> {
  if (task.deliveryPin || task.pinWaivedAt) return task.deliveryPin;
  const settings = await settingValues(db, task.organizationId, task.branchId);
  const [order] = await db.select({ total: coreOrders.total }).from(coreOrders).where(eq(coreOrders.id, task.orderId));
  return order && pinRuleApplies(settings["dispatch.pin_rule"], settings["dispatch.pin_threshold"], { total: order.total, codAmount: task.codAmount }) ? newDeliveryPin() : null;
}

/**
 * A task as staff see it: whether a PIN is needed, never the PIN itself. Only the customer and
 * Crumb know it, so a dispute can't be settled by someone passing it to the driver.
 */
export function withoutPin<T extends Task>(task: T) {
  const { deliveryPin, pinAttempts, pinVerifiedAt, pinWaivedAt, ...rest } = task;
  return { ...rest, pin: deliveryPin ? { needed: !pinWaivedAt, waived: !!pinWaivedAt, verified: !!pinVerifiedAt, attempts: pinAttempts } : null };
}

/** Whether completing this order needs the customer's PIN. */
export const pinNeeded = (task: Pick<Task, "deliveryPin" | "pinWaivedAt">) => !!task.deliveryPin && !task.pinWaivedAt;

/**
 * Checks the PIN the driver typed before the delivery completes. A wrong one counts, and is kept
 * even though the completion fails; after PIN_MAX_ATTEMPTS only a dispatcher can finish the order.
 */
export async function checkDeliveryPin(db: Db, organizationId: string, taskId: string, typed: unknown): Promise<"pin" | "pin_waived" | null> {
  const [task] = await db.select().from(dispatchDeliveryTasks).where(and(eq(dispatchDeliveryTasks.id, taskId), eq(dispatchDeliveryTasks.organizationId, organizationId)));
  if (!task) throw fail(404, "Delivery task not found");
  if (!task.deliveryPin) return null;
  if (task.pinWaivedAt) return "pin_waived";
  if (task.pinAttempts >= PIN_MAX_ATTEMPTS) throw fail(409, "Too many wrong PINs. Ask the dispatcher to complete this order.");
  if (typed === undefined || typed === null || typed === "") throw fail(422, "This order needs the customer's delivery PIN");
  if (pinMatches(task.deliveryPin, typed)) return "pin";
  await db.update(dispatchDeliveryTasks).set({ pinAttempts: sql`${dispatchDeliveryTasks.pinAttempts} + 1` }).where(eq(dispatchDeliveryTasks.id, taskId));
  const left = PIN_MAX_ATTEMPTS - task.pinAttempts - 1;
  throw fail(422, left > 0 ? `That PIN doesn't match. ${left} ${left === 1 ? "try" : "tries"} left.` : "That PIN doesn't match. Ask the dispatcher to complete this order.");
}

/**
 * A dispatcher asks for a PIN on an open order (a new one, or the waived one back), or waives it.
 * Neither bumps the task's version: the PIN isn't part of the plan, so it never causes a 409.
 */
export async function pinAction(db: Db, organizationId: string, taskId: string, action: "REQUIRE" | "WAIVE"): Promise<{ before: { required: boolean }; after: { required: boolean } }> {
  return db.transaction(async (tx) => {
    const [task] = await tx.select().from(dispatchDeliveryTasks).where(and(eq(dispatchDeliveryTasks.id, taskId), eq(dispatchDeliveryTasks.organizationId, organizationId))).for("update");
    if (!task) throw fail(404, "Delivery task not found");
    if (isTerminal(DELIVERY, task.deliveryState)) throw fail(409, "This order has already ended");
    const before = { required: pinNeeded(task) };
    if (action === "REQUIRE") {
      await tx.update(dispatchDeliveryTasks).set({ deliveryPin: task.deliveryPin ?? newDeliveryPin(), pinWaivedAt: null, pinAttempts: 0, updatedAt: new Date() }).where(eq(dispatchDeliveryTasks.id, taskId));
    } else {
      if (!task.deliveryPin) throw fail(409, "This order doesn't need a PIN");
      await tx.update(dispatchDeliveryTasks).set({ pinWaivedAt: new Date(), updatedAt: new Date() }).where(eq(dispatchDeliveryTasks.id, taskId));
    }
    return { before, after: { required: action === "REQUIRE" } };
  });
}
