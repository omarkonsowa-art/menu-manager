import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { guestArabic, zonesQuoter, onlineOrdering, placeGuestOrder, quoteGuestOrder, setOnlineOrdering, type GuestLookup, type GuestOrder } from "../online-orders";
import { resolveCustomer } from "../customer-auth";
import { schema } from "@menu/db";
import { and, eq } from "drizzle-orm";

const { branches, brands } = schema;

/**
 * Online ordering. Guests reach /public/orders through the guest menu worker (which also limits each
 * address); there is no account, so the menu link is the key and every answer is no-store.
 * Staff switch it on per branch under /orders/online/:branchId (branch.manage).
 */
export function registerPublicOrderRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;
  const quoter = deps.deliveryQuoter ?? zonesQuoter;

  /** Guests read problems in their own language (the checkout sends lang; Arabic unless it says en). */
  const service = async <T>(lang: unknown, fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status === 400 || status === 401 || status === 404 || status === 409 || status === 422 || status === 429) throw new HTTPException(status, { message: lang === "en" ? (err as Error).message : guestArabic((err as Error).message, status) });
      throw err;
    }
  };

  const staffService = async <T>(fn: () => Promise<T>): Promise<T> => service("en", fn);

  const guestBody = async (c: Ctx): Promise<GuestOrder> => {
    const b = await c.req.json<GuestOrder>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    return b;
  };

  /** The app's signed-in guest (the guest worker passes Authorization on), looked up only when a reward is spent. */
  const guestOf = (c: Ctx): GuestLookup => async (organizationId) => {
    const token = c.req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1] ?? null;
    const who = await resolveCustomer(db, organizationId, token);
    return who ? { customerId: who.customer.id, phone: who.customer.phone } : null;
  };

  app.post("/public/orders/quote", async (c) => {
    c.header("Cache-Control", "no-store");
    const b = await guestBody(c);
    return c.json(await service(b.lang, () => quoteGuestOrder(db, store, quoter, b, new Date(), guestOf(c))));
  });

  app.post("/public/orders", async (c) => {
    c.header("Cache-Control", "no-store");
    const b = await guestBody(c);
    const r = await service(b.lang, () => placeGuestOrder(db, store, quoter, b, new Date(), guestOf(c)));
    // trackToken opens GET /track/:token (delivery orders once Dispatch is on); trackUrl is the same as a web page.
    const trackUrl = r.trackToken && deps.trackBaseUrl ? `${deps.trackBaseUrl.replace(/\/$/, "")}/t/${r.trackToken}` : null;
    return c.json({ number: r.number, subtotal: r.subtotal, discount: r.discount, deliveryFee: r.deliveryFee, total: r.total, placedAt: r.placedAt, trackToken: r.trackToken, trackUrl }, 201);
  });

  /* ----- staff side: the switch ----- */

  const branchOf = async (c: Ctx) => {
    const p = merchant(c);
    const orgId = p.user.organizationId!;
    const branchId = c.req.param("branchId")!;
    const [b] = await db.select({ id: branches.id }).from(branches).innerJoin(brands, eq(brands.id, branches.brandId)).where(and(eq(branches.id, branchId), eq(brands.organizationId, orgId)));
    if (!b) throw new HTTPException(404, { message: "Branch not found" });
    return { p, orgId, branchId };
  };

  app.get("/orders/online/:branchId", async (c) => {
    const { p, orgId, branchId } = await branchOf(c);
    demand(p, "branch.manage", await branchTarget(db, p, branchId));
    return c.json({ on: await staffService(() => onlineOrdering(db, orgId, branchId)) });
  });

  app.put("/orders/online/:branchId", async (c) => {
    const { p, orgId, branchId } = await branchOf(c);
    demand(p, "branch.manage", await branchTarget(db, p, branchId));
    const b = await c.req.json<{ on?: unknown }>().catch(() => ({}) as { on?: unknown });
    if (typeof b.on !== "boolean") throw new HTTPException(400, { message: "on must be true or false" });
    const before = await onlineOrdering(db, orgId, branchId);
    await setOnlineOrdering(db, store, orgId, branchId, b.on, p.user.id);
    await audit(db, { ...actorOf(p), action: "orders.online.set", entity: "branch", entityId: branchId, branchId, before: { on: before }, after: { on: b.on } });
    return c.json({ on: b.on });
  });
}
