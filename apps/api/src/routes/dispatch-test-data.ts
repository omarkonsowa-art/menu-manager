import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { Actor } from "@crumb/core";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { clearTestData, generateTestData, moveTestDrivers, testDataSummary } from "../dispatch-test-data";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { noteBranches, noteLocation } from "../live";

/**
 * Staging's Dispatch test mode (see dispatch-test-data.ts). Registered only when the deployment has
 * test mode on, so in production these addresses don't exist at all and the console shows nothing.
 * Making or clearing test data needs both dispatch.drivers.manage and dispatch.assign on the branch;
 * the Dispatch module gate and live updates come from the /dispatch/* middleware.
 */
export function registerDispatchTestRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  if (!deps.dispatchTestMode) return;
  const { db } = deps;

  const onBranch = async (c: Ctx) => {
    const p = merchant(c);
    const branchId = c.req.param("branchId")!;
    demand(p, ["dispatch.drivers.manage", "dispatch.assign"], await branchTarget(db, p, branchId));
    noteBranches([branchId]);
    const actor: Actor = { kind: "user", id: p.user.id };
    return { p, orgId: p.user.organizationId!, branchId, actor };
  };

  const service = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 400 || status === 404 || status === 409) throw new HTTPException(status, { message: (err as Error).message });
      throw err;
    }
  };

  app.get("/dispatch/branches/:branchId/test-data", async (c) => {
    const { branchId } = await onBranch(c);
    return c.json(await testDataSummary(db, branchId));
  });

  app.post("/dispatch/branches/:branchId/test-data", async (c) => {
    const { p, orgId, branchId, actor } = await onBranch(c);
    const b = (await c.req.json<{ orders?: unknown; drivers?: unknown }>().catch(() => null)) ?? {};
    const count = (v: unknown) => (v === undefined ? 0 : typeof v === "number" && Number.isInteger(v) ? v : NaN);
    const input = { orders: count(b.orders), drivers: count(b.drivers) };
    if (Number.isNaN(input.orders) || Number.isNaN(input.drivers)) throw new HTTPException(400, { message: "orders and drivers must be whole numbers" });
    const result = await service(() => generateTestData(db, orgId, branchId, input, actor));
    await audit(db, { ...actorOf(p), action: "dispatch.test_data.generate", entity: "branch", entityId: branchId, branchId, after: result.made });
    return c.json(result, 201);
  });

  /** One GPS step for the test drivers on shift; the console calls it every few seconds while test drivers exist. */
  app.post("/dispatch/branches/:branchId/test-data/move", async (c) => {
    const { orgId, branchId } = await onBranch(c);
    const moved = await service(() => moveTestDrivers(db, orgId, branchId));
    for (const m of moved) noteLocation(m.driverId, m.point);
    return c.json({ moved: moved.length });
  });

  app.delete("/dispatch/branches/:branchId/test-data", async (c) => {
    const { p, orgId, branchId } = await onBranch(c);
    const cleared = await service(() => clearTestData(db, orgId, branchId));
    await audit(db, { ...actorOf(p), action: "dispatch.test_data.clear", entity: "branch", entityId: branchId, branchId, after: cleared });
    return c.json(cleared);
  });
}
