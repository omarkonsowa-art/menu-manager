import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Actor } from "@crumb/core";
import { listOrders } from "../order-entry";
import { audit } from "../audit";
import { branchTarget, can, demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { cancelOrder, changeOrder, getOrder, liveMenu, takeOrder, type TakenOrder } from "../order-entry";
import { orderPayment, refundOrder } from "../online-orders";

/**
 * Orders staff take by phone and WhatsApp (Crumb Core). Prices come from the branch's live menu;
 * the order goes to the Dispatch queue when Dispatch is on. Needs orders.take on the order's branch.
 */
export function registerOrderRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;

  const service = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 400 || status === 404 || status === 409 || status === 422 || status === 502) throw new HTTPException(status, { message: (err as Error).message });
      throw err;
    }
  };

  const ctx = (c: Ctx) => {
    const p = merchant(c);
    const actor: Actor = { kind: "user", id: p.user.id };
    return { p, orgId: p.user.organizationId!, actor };
  };

  const body = async (c: Ctx): Promise<TakenOrder> => {
    const b = await c.req.json<TakenOrder>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    return b;
  };

  /** Reads the order through the person's organization (404 otherwise), then checks orders.take on its branch. */
  const ownOrder = async (c: Ctx) => {
    const { p, orgId, actor } = ctx(c);
    const order = await service(() => getOrder(db, orgId, c.req.param("orderId")!));
    demand(p, "orders.take", await branchTarget(db, p, order.branchId));
    return { p, orgId, actor, order };
  };

  /**
   * The branch's live menu for the order entry screen: the published snapshot staff orders are priced
   * from, so what the screen shows is what the order will cost.
   */
  app.get("/orders/menu/:branchId", async (c) => {
    const { p } = ctx(c);
    const branchId = c.req.param("branchId");
    demand(p, "orders.take", await branchTarget(db, p, branchId));
    return c.json(await service(() => liveMenu(store, branchId)));
  });

  app.post("/orders", async (c) => {
    const { p, orgId, actor } = ctx(c);
    const b = await body(c);
    if (typeof b.branchId !== "string") throw new HTTPException(400, { message: "Choose the branch" });
    demand(p, "orders.take", await branchTarget(db, p, b.branchId));
    const r = await service(() => takeOrder(db, store, orgId, b, actor));
    await audit(db, { ...actorOf(p), action: "order.take", entity: "order", entityId: r.orderId, branchId: b.branchId, after: { number: r.number, source: b.source, channel: b.channel, total: r.total } });
    return c.json(await getOrder(db, orgId, r.orderId), 201);
  });

  /** A branch's orders in a window, any source: for people who take orders or run dispatch there. */
  app.get("/orders", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.query("branchId");
    if (!branchId) throw new HTTPException(400, { message: "Choose the branch" });
    const target = await branchTarget(db, p, branchId);
    if (!can(p, "orders.take", target) && !can(p, "dispatch.view", target)) throw new HTTPException(403, { message: "You don't have permission for this (orders.take or dispatch.view)" });
    return c.json(await service(() => listOrders(db, orgId, branchId, new Date(c.req.query("since") ?? ""), new Date(c.req.query("until") ?? ""))));
  });

  app.get("/orders/:orderId", async (c) => c.json((await ownOrder(c)).order));

  app.put("/orders/:orderId", async (c) => {
    const { p, orgId, actor, order } = await ownOrder(c);
    const b = await body(c);
    const r = await service(() => changeOrder(db, store, orgId, order.id, b, actor));
    await audit(db, { ...actorOf(p), action: "order.change", entity: "order", entityId: order.id, branchId: order.branchId, before: { total: order.total, items: order.items.length }, after: { total: r.total, items: b.items?.length ?? 0 } });
    return c.json(await getOrder(db, orgId, order.id));
  });

  /**
   * The order's online payment (null when paid otherwise), for whoever takes, prepares or refunds
   * orders at its branch. refundable: what's left to give back, when this person may refund.
   */
  app.get("/orders/:orderId/payment", async (c) => {
    const { p, orgId } = ctx(c);
    const order = await service(() => getOrder(db, orgId, c.req.param("orderId")!));
    const target = await branchTarget(db, p, order.branchId);
    if (!can(p, "orders.take", target) && !can(p, "orders.prepare", target) && !can(p, "orders.refund", target)) throw new HTTPException(403, { message: "You don't have permission for this (orders.take, orders.prepare or orders.refund)" });
    const payment = await orderPayment(db, orgId, order.id);
    const refundable = payment && payment.state === "paid" && can(p, "orders.refund", target) ? payment.amount - payment.refunded : 0;
    return c.json({ payment, refundable });
  });

  /** Gives back money paid online for the order: { amount? (minor units, default all that's left), reason? }. Needs orders.refund. */
  app.post("/orders/:orderId/refund", async (c) => {
    const { p, orgId } = ctx(c);
    const order = await service(() => getOrder(db, orgId, c.req.param("orderId")!));
    demand(p, "orders.refund", await branchTarget(db, p, order.branchId));
    const b = await c.req.json<{ amount?: unknown; reason?: unknown }>().catch(() => ({}) as { amount?: unknown; reason?: unknown });
    const before = await orderPayment(db, orgId, order.id);
    const payment = await service(() => refundOrder(db, deps.payments?.provider, orgId, order.id, b, p.user.id));
    await audit(db, { ...actorOf(p), action: "order.refund", entity: "order", entityId: order.id, branchId: order.branchId, before: { refunded: before?.refunded ?? 0 }, after: { number: order.number, refunded: payment.refunded, state: payment.state, reason: typeof b.reason === "string" ? b.reason.slice(0, 300) : null } });
    return c.json({ payment, refundable: payment.state === "paid" ? payment.amount - payment.refunded : 0 });
  });

  app.post("/orders/:orderId/cancel", async (c) => {
    const { p, orgId, actor, order } = await ownOrder(c);
    const b = await c.req.json<{ reason?: unknown }>().catch(() => ({}) as { reason?: unknown });
    const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 500) : null;
    await service(() => cancelOrder(db, orgId, order.id, actor));
    await audit(db, { ...actorOf(p), action: "order.cancel", entity: "order", entityId: order.id, branchId: order.branchId, after: { number: order.number, reason } });
    return c.json(await getOrder(db, orgId, order.id));
  });
}
