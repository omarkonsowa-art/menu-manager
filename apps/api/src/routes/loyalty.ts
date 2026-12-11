import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { and, eq } from "drizzle-orm";
import { DEFAULT_CONFIG, type LoyaltyConfig } from "@crumb/loyalty";
import { schema } from "@menu/db";
import { activeModules } from "../accounts";
import { audit } from "../audit";
import { canAnywhere } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";
import { activeConfig, configHistory, loyaltySummary, saveConfig } from "../loyalty";

const { coreCustomers } = schema;

/**
 * Crumb Loyalty for staff (needs the loyalty module switched on):
 *   GET /loyalty/config            loyalty.manage → { current, defaults, history }
 *   PUT /loyalty/config            loyalty.manage { enabled, config?, note? } → a new version
 *   GET /customers/:id/loyalty     customers.view → the guest's summary (same shape as the app's)
 * Saving never edits an earlier version: orders keep the version they were processed under.
 */
export function registerLoyaltyRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const orgWithLoyalty = async (orgId: string) => {
    if (!(await activeModules(db, orgId)).includes("loyalty")) throw new HTTPException(404, { message: "Crumb Loyalty isn't switched on for this organization" });
    return orgId;
  };

  app.get("/loyalty/config", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const current = await activeConfig(db, orgId);
    return c.json({ current, defaults: DEFAULT_CONFIG, history: await configHistory(db, orgId) });
  });

  app.put("/loyalty/config", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    if (typeof body.enabled !== "boolean") throw new HTTPException(400, { message: "Say whether the program is on (enabled: true or false)" });
    if (body.note !== undefined && body.note !== null && (typeof body.note !== "string" || body.note.length > 500)) throw new HTTPException(400, { message: "A note is text up to 500 characters" });
    if (body.config !== undefined && (!body.config || typeof body.config !== "object" || Array.isArray(body.config))) throw new HTTPException(400, { message: "The loyalty settings aren't in the right shape" });
    const before = await activeConfig(db, orgId);
    const config = (body.config as LoyaltyConfig | undefined) ?? before?.config ?? DEFAULT_CONFIG;
    try {
      const saved = await saveConfig(db, orgId, { enabled: body.enabled, config, note: (body.note as string | null | undefined) ?? null }, { kind: "user", id: p.user.id });
      await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_config", entityId: `${orgId}:${saved.version}`, before, after: saved });
      return c.json({ current: saved });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500) throw new HTTPException(status as ContentfulStatusCode, { message: (err as Error).message });
      throw err;
    }
  });

  app.get("/customers/:id/loyalty", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "customers.view")) throw new HTTPException(403, { message: "You don't have permission for this (customers.view)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const [customer] = await db
      .select({ id: coreCustomers.id })
      .from(coreCustomers)
      .where(and(eq(coreCustomers.id, c.req.param("id")), eq(coreCustomers.organizationId, orgId)));
    if (!customer) throw new HTTPException(404, { message: "Customer not found" });
    return c.json(await loyaltySummary(db, orgId, customer.id));
  });
}
