import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { and, eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { canAnywhere } from "../auth/access";
import { audit } from "../audit";
import { pointsSummary, programRules, saveRules } from "../loyalty";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { coreCustomers } = schema;

/**
 * Crumb Loyalty for staff:
 *   GET /loyalty/program                     (loyalty.manage)  → the organization's points rules
 *   PUT /loyalty/program  { enabled?, earnRateMilli?, streakStepPct?, streakMaxPct?, redeemPoints?,
 *                           redeemValue?, minRedeem?, expiryMonths? }   → the rules after the change
 *   GET /customers/:id/points                (customers.view)  → balance, streak and latest entries
 * Customers and points belong to the organization, so the capability on any scope is enough.
 */
export function registerLoyaltyRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const service = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500) throw new HTTPException(status as ContentfulStatusCode, { message: (err as Error).message });
      throw err;
    }
  };

  app.get("/loyalty/program", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    return c.json(await programRules(db, p.user.organizationId!));
  });

  app.put("/loyalty/program", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    const orgId = p.user.organizationId!;
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    const { before, after } = await service(() => saveRules(db, orgId, body));
    await audit(db, { ...actorOf(p), organizationId: orgId, action: "loyalty.program", entity: "organization", entityId: orgId, brandId: null, branchId: null, before, after });
    return c.json(after);
  });

  app.get("/customers/:id/points", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "customers.view")) throw new HTTPException(403, { message: "You don't have permission for this (customers.view)" });
    const orgId = p.user.organizationId!;
    const [customer] = await db.select({ id: coreCustomers.id }).from(coreCustomers).where(and(eq(coreCustomers.id, c.req.param("id")), eq(coreCustomers.organizationId, orgId)));
    if (!customer) throw new HTTPException(404, { message: "Customer not found" });
    return c.json(await pointsSummary(db, orgId, customer.id));
  });
}
