import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { canAnywhere, reaches } from "../auth/access";
import { lookupCustomer } from "../customers";
import { merchant, type ApiDeps, type AppEnv } from "../env";

/**
 * Crumb Core customers for staff taking orders by phone or WhatsApp. Customers belong to the
 * organization, not a branch, so customers.view on any scope finds them; recent orders are limited
 * to branches the person can see.
 */
export function registerCustomerRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  app.get("/customers/lookup", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "customers.view")) throw new HTTPException(403, { message: "You don't have permission for this (customers.view)" });
    const orgId = p.user.organizationId!;
    try {
      return c.json(await lookupCustomer(db, orgId, c.req.query("phone") ?? "", (b) => reaches(p, { orgId, brandId: b.brandId, branchId: b.id })));
    } catch (err) {
      if ((err as { status?: number }).status === 400) throw new HTTPException(400, { message: (err as Error).message });
      throw err;
    }
  });
}
