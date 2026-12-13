import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { branchTarget, demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { liveChanges, noteBranches, noteTasks } from "../live";
import { customerPushAfter } from "../customer-push";
import { driversOfTasks } from "../dispatch-driver-run";
import type { Actor } from "@crumb/core";
import { branchBoard, manualAccept, orderBranchId, orderTask, prepAction, setManualAccept, PREP_ACTIONS, type PrepAction } from "../branch-prep";
import { acceptOrder, cancelOrder } from "../order-entry";
import { branchBusy, setBranchBusy, type BusyChange } from "../branch-busy";
import { audit } from "../audit";

/**
 * The branch's incoming orders (any source, delivery and pickup) and moving them along: start
 * preparing, ready, handed over. Needs orders.prepare on the branch. A change to a delivery order
 * reaches the Dispatcher Console, the driver and the customer's tracking like a console change.
 */
export function registerBranchPrepRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const service = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 400 || status === 404 || status === 409) throw new HTTPException(status, { message: (err as Error).message });
      throw err;
    }
  };

  const ctx = (c: Ctx) => {
    const p = merchant(c);
    return { p, orgId: p.user.organizationId! };
  };

  app.use("/prep/*", liveChanges(deps.live, (taskIds, since) => driversOfTasks(db, taskIds, since), customerPushAfter(db, deps.push)));

  app.get("/prep/branches/:branchId/orders", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    demand(p, "orders.prepare", await branchTarget(db, p, branchId));
    const [board, busy] = await Promise.all([service(() => branchBoard(db, orgId, branchId)), branchBusy(db, orgId, branchId)]);
    return c.json({ ...board, busy });
  });

  /** Busy mode: pause online orders for a while, or add minutes to new orders' preparation. */
  app.get("/prep/branches/:branchId/busy", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    demand(p, "orders.prepare", await branchTarget(db, p, branchId));
    return c.json(await branchBusy(db, orgId, branchId));
  });

  app.put("/prep/branches/:branchId/busy", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    demand(p, "orders.prepare", await branchTarget(db, p, branchId));
    const b = await c.req.json<BusyChange>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    const before = await branchBusy(db, orgId, branchId);
    const after = await service(() => setBranchBusy(db, orgId, branchId, b, p.user.id));
    await audit(db, { ...actorOf(p), action: "orders.busy.set", entity: "branch", entityId: branchId, branchId, before: { ...before }, after: { ...after } });
    return c.json(after);
  });

  app.post("/prep/orders/:orderId", async (c) => {
    const { p, orgId } = ctx(c);
    const orderId = c.req.param("orderId");
    const b = await c.req.json<{ action?: unknown; version?: unknown }>().catch(() => null);
    if (!b || !PREP_ACTIONS.includes(b.action as PrepAction)) throw new HTTPException(400, { message: `action must be one of ${PREP_ACTIONS.join(", ")}` });
    if (typeof b.version !== "number" || !Number.isInteger(b.version) || b.version < 0) throw new HTTPException(400, { message: "Send the version you last saw" });
    const branchId = await service(() => orderBranchId(db, orgId, orderId));
    demand(p, "orders.prepare", await branchTarget(db, p, branchId));
    const r = await service(() => prepAction(db, orgId, orderId, b.action as PrepAction, b.version as number));
    noteBranches([branchId]);
    if (r.taskId) noteTasks([r.taskId]);
    return c.json({ version: r.version });
  });

  /** Branches that accept online orders by hand: the switch, read by the board, set from it. */
  app.get("/prep/branches/:branchId/accept-mode", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    demand(p, "orders.prepare", await branchTarget(db, p, branchId));
    return c.json({ manual: await manualAccept(db, orgId, branchId) });
  });

  app.put("/prep/branches/:branchId/accept-mode", async (c) => {
    const { p, orgId } = ctx(c);
    const branchId = c.req.param("branchId");
    demand(p, "orders.prepare", await branchTarget(db, p, branchId));
    const b = await c.req.json<{ manual?: unknown }>().catch(() => ({}) as { manual?: unknown });
    if (typeof b.manual !== "boolean") throw new HTTPException(400, { message: "manual must be true or false" });
    const before = await manualAccept(db, orgId, branchId);
    await setManualAccept(db, orgId, branchId, b.manual, p.user.id);
    await audit(db, { ...actorOf(p), action: "orders.accept_mode.set", entity: "branch", entityId: branchId, branchId, before: { manual: before }, after: { manual: b.manual } });
    return c.json({ manual: b.manual });
  });

  /** Accepts or rejects an online order waiting for the branch. Rejecting cancels it and tells the guest. */
  for (const verb of ["accept", "reject"] as const) {
    app.post(`/prep/orders/:orderId/${verb}`, async (c) => {
      const { p, orgId } = ctx(c);
      const orderId = c.req.param("orderId")!;
      const branchId = await service(() => orderBranchId(db, orgId, orderId));
      demand(p, "orders.prepare", await branchTarget(db, p, branchId));
      const actor: Actor = { kind: "user", id: p.user.id };
      const b = await c.req.json<{ reason?: unknown }>().catch(() => ({}) as { reason?: unknown });
      const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 500) : null;
      await service(() => (verb === "accept" ? acceptOrder(db, orgId, orderId, actor) : cancelOrder(db, orgId, orderId, actor)));
      noteBranches([branchId]);
      const taskId = await orderTask(db, orderId);
      if (taskId) noteTasks([taskId]);
      await audit(db, { ...actorOf(p), action: `order.${verb}`, entity: "order", entityId: orderId, branchId, after: verb === "reject" ? { reason } : {} });
      return c.json({ ok: true });
    });
  }
}
