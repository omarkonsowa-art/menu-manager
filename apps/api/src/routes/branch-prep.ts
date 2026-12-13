import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { branchTarget, demand } from "../auth/access";
import { merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { liveChanges, noteBranches, noteTasks } from "../live";
import { customerPushAfter } from "../customer-push";
import { driversOfTasks } from "../dispatch-driver-run";
import { branchBoard, orderBranchId, prepAction, PREP_ACTIONS, type PrepAction } from "../branch-prep";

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
    return c.json(await service(() => branchBoard(db, orgId, branchId)));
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
}
