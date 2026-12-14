import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { KITCHEN, TransitionError, transition, type KitchenState } from "@crumb/dispatch";
import { schema, type Db } from "@menu/db";
import { kitchenAction } from "./dispatch";

const { coreOrders, coreOrderItems, coreOrderPrep, coreCustomers, coreAddresses, coreSettings, dispatchDeliveryTasks, branches } = schema;

/**
 * Core branch setting: online orders wait for the branch to accept them (true), or are accepted as
 * they come in (off, the default). Staff orders are always accepted: staff took them.
 */
export const MANUAL_ACCEPT_SETTING = "orders.accept_manual";

export async function manualAccept(db: Db, organizationId: string, branchId: string): Promise<boolean> {
  const [row] = await db
    .select({ value: coreSettings.value })
    .from(coreSettings)
    .where(and(eq(coreSettings.organizationId, organizationId), eq(coreSettings.key, MANUAL_ACCEPT_SETTING), eq(coreSettings.level, "branch"), eq(coreSettings.scopeId, branchId)));
  return row?.value === true;
}

export async function setManualAccept(db: Db, organizationId: string, branchId: string, manual: boolean, actorId: string): Promise<void> {
  await db
    .insert(coreSettings)
    .values({ organizationId, key: MANUAL_ACCEPT_SETTING, level: "branch", scopeId: branchId, value: manual, updatedBy: actorId })
    .onConflictDoUpdate({ target: [coreSettings.key, coreSettings.level, coreSettings.scopeId], set: { value: manual, updatedBy: actorId, updatedAt: new Date() } });
}

const fail = (status: 400 | 404 | 409, message: string) => Object.assign(new Error(message), { status });

/**
 * Branch order receiving (Mabroom delivery M2): the branch sees every order coming in, from any
 * source and channel, and moves it along: start preparing, ready, handed over. A delivery order's
 * kitchen state lives on its Dispatch task (the console and the driver app read it there); any
 * other order keeps it in core.order_prep, until Crumb Kitchen exists.
 */

/** What the branch can do to an order from its board. Cancelling stays with the order (orders.take). */
export const PREP_ACTIONS = ["START_PREPARATION", "MARK_READY", "HAND_OFF"] as const;
export type PrepAction = (typeof PREP_ACTIONS)[number];

/** How far back the board looks: a long service day, so last night's late orders are gone by lunch. */
const BOARD_HOURS = 16;
/** Most orders one board answers. */
const BOARD_LIMIT = 200;

export interface BoardOrder {
  id: string;
  number: string;
  source: string;
  channel: string;
  /** Commercial state (Core): pending (waiting for the branch to accept), accepted, cancelled or completed. */
  state: string;
  placedAt: string;
  scheduledFor: string | null;
  notes: string | null;
  total: number;
  paymentType: string | null;
  customer: { name: string | null } | null;
  area: string | null;
  items: { id: string; name: string; quantity: number; options: string[]; notes: string | null }[];
  /** Where the order is in the branch. `on` says which record holds it; `version` guards each change. */
  prep: { state: KitchenState; version: number; readyAt: string | null; on: "dispatch" | "branch" };
  /** The delivery, when Dispatch runs it. */
  delivery: { deliveryState: string } | null;
}

/** A branch's orders of the last service hours (and ones scheduled from then on), newest first, with their lines. */
export async function branchBoard(db: Db, organizationId: string, branchId: string, now = new Date()): Promise<{ branch: { id: string; nameEn: string; nameAr: string }; manualAccept: boolean; orders: BoardOrder[]; truncated: boolean }> {
  const [branch] = await db.select({ id: branches.id, nameEn: branches.nameEn, nameAr: branches.nameAr }).from(branches).where(eq(branches.id, branchId));
  if (!branch) throw fail(404, "Branch not found");
  const since = new Date(now.getTime() - BOARD_HOURS * 3_600_000);
  const rows = await db
    .select({ order: coreOrders, customerName: coreCustomers.name, area: coreAddresses.area })
    .from(coreOrders)
    .leftJoin(coreCustomers, eq(coreCustomers.id, coreOrders.customerId))
    .leftJoin(coreAddresses, eq(coreAddresses.id, coreOrders.addressId))
    .where(and(eq(coreOrders.organizationId, organizationId), eq(coreOrders.branchId, branchId), or(gte(coreOrders.placedAt, since), gte(coreOrders.scheduledFor, since))))
    .orderBy(desc(coreOrders.placedAt))
    .limit(BOARD_LIMIT + 1);
  const kept = rows.slice(0, BOARD_LIMIT);
  const ids = kept.map((r) => r.order.id);
  const [items, tasks, preps] = ids.length
    ? await Promise.all([
        db.select().from(coreOrderItems).where(inArray(coreOrderItems.orderId, ids)).orderBy(coreOrderItems.sort),
        db.select({ orderId: dispatchDeliveryTasks.orderId, kitchenState: dispatchDeliveryTasks.kitchenState, deliveryState: dispatchDeliveryTasks.deliveryState, readyAt: dispatchDeliveryTasks.readyAt, version: dispatchDeliveryTasks.version }).from(dispatchDeliveryTasks).where(inArray(dispatchDeliveryTasks.orderId, ids)),
        db.select().from(coreOrderPrep).where(inArray(coreOrderPrep.orderId, ids)),
      ])
    : [[], [], []];
  const itemsOf = new Map<string, BoardOrder["items"]>();
  for (const i of items) {
    const list = itemsOf.get(i.orderId) ?? [];
    list.push({ id: i.id, name: i.name, quantity: i.quantity, options: i.options.map((o) => o.name), notes: i.notes });
    itemsOf.set(i.orderId, list);
  }
  const taskOf = new Map(tasks.map((t) => [t.orderId, t]));
  const prepOf = new Map(preps.map((p) => [p.orderId, p]));
  return {
    branch,
    manualAccept: await manualAccept(db, organizationId, branchId),
    orders: kept.map(({ order: o, customerName, area }) => {
      const task = taskOf.get(o.id);
      const prep = prepOf.get(o.id);
      return {
        id: o.id,
        number: o.externalRef,
        source: o.source,
        channel: o.channel,
        state: o.commercialState,
        placedAt: o.placedAt.toISOString(),
        scheduledFor: o.scheduledFor?.toISOString() ?? null,
        notes: o.notes,
        total: o.total,
        paymentType: o.paymentType,
        customer: customerName ? { name: customerName } : null,
        area: area ?? null,
        items: itemsOf.get(o.id) ?? [],
        prep: task
          ? { state: task.kitchenState as KitchenState, version: task.version, readyAt: task.readyAt?.toISOString() ?? null, on: "dispatch" as const }
          : { state: branchState(o.commercialState, prep?.state), version: prep?.version ?? 0, readyAt: prep?.readyAt?.toISOString() ?? null, on: "branch" as const },
        delivery: task ? { deliveryState: task.deliveryState } : null,
      };
    }),
    truncated: rows.length > BOARD_LIMIT,
  };
}

/** An order without a delivery task: a cancelled order stops in the kitchen too; a finished pickup was handed over. */
function branchState(commercialState: string, stored: KitchenState | undefined): KitchenState {
  if (commercialState === "cancelled" && stored !== "handed_off") return "cancelled";
  if (commercialState === "completed" && !stored) return "handed_off";
  return stored ?? "queued";
}

/** The order's branch and its Dispatch task, for the permission check and live updates around a change. */
export async function orderTask(db: Db, orderId: string): Promise<string | null> {
  const [task] = await db.select({ id: dispatchDeliveryTasks.id }).from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.orderId, orderId));
  return task?.id ?? null;
}

/** The order's branch, for the permission check before a change. */
export async function orderBranchId(db: Db, organizationId: string, orderId: string): Promise<string> {
  const [o] = await db.select({ branchId: coreOrders.branchId }).from(coreOrders).where(and(eq(coreOrders.id, orderId), eq(coreOrders.organizationId, organizationId)));
  if (!o) throw fail(404, "Order not found");
  return o.branchId;
}

/**
 * Moves an order along in the branch. A delivery order with a Dispatch task changes the task's
 * kitchen state (the driver hands it over by picking it up, so HAND_OFF isn't offered there). Any
 * other order changes its order_prep row; handing over a pickup order completes it.
 * Returns the new version and, for a delivery order, the task that changed.
 */
export async function prepAction(db: Db, organizationId: string, orderId: string, action: PrepAction, expectedVersion: number): Promise<{ version: number; taskId: string | null }> {
  const [o] = await db.select().from(coreOrders).where(and(eq(coreOrders.id, orderId), eq(coreOrders.organizationId, organizationId)));
  if (!o) throw fail(404, "Order not found");
  if (o.commercialState === "pending") throw fail(409, "Accept the order first");
  const [task] = await db.select({ id: dispatchDeliveryTasks.id }).from(dispatchDeliveryTasks).where(eq(dispatchDeliveryTasks.orderId, orderId));
  if (task) {
    if (action === "HAND_OFF") throw fail(409, "The driver takes this order over when they pick it up");
    return { version: await kitchenAction(db, organizationId, task.id, action, expectedVersion), taskId: task.id };
  }
  return db.transaction(async (tx) => {
    const [order] = await tx.select({ commercialState: coreOrders.commercialState }).from(coreOrders).where(eq(coreOrders.id, orderId)).for("update");
    if (order!.commercialState === "cancelled") throw fail(409, "This order was cancelled");
    const [row] = await tx.select().from(coreOrderPrep).where(eq(coreOrderPrep.orderId, orderId));
    const current = branchState(order!.commercialState, row?.state);
    if ((row?.version ?? 0) !== expectedVersion) throw fail(409, "Someone else changed this order first. Refresh and try again.");
    let next: KitchenState;
    try {
      next = transition(KITCHEN, current, action);
    } catch (err) {
      if (err instanceof TransitionError) throw fail(409, (err as Error).message);
      throw err;
    }
    const now = new Date();
    const set = { state: next, readyAt: next === "ready" ? now : (row?.readyAt ?? null), handedOffAt: next === "handed_off" ? now : (row?.handedOffAt ?? null), updatedAt: now };
    const [saved] = await tx
      .insert(coreOrderPrep)
      .values({ orderId, organizationId, branchId: o.branchId, ...set, version: 1 })
      .onConflictDoUpdate({ target: coreOrderPrep.orderId, set: { ...set, version: sql`${coreOrderPrep.version} + 1` } })
      .returning({ version: coreOrderPrep.version });
    if (next === "handed_off" && order!.commercialState === "accepted") await tx.update(coreOrders).set({ commercialState: "completed", updatedAt: now }).where(eq(coreOrders.id, orderId));
    return { version: saved!.version, taskId: null };
  });
}
