import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { audit } from "../audit";
import { branchTarget, demand } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { guestArabic, guestPaymentStatus, zonesQuoter, onlineOrdering, placeGuestOrder, quoteGuestOrder, setOnlineOrdering, settlePayment, settleTestPayment, startGuestPayment, type GuestLookup, type GuestOrder } from "../online-orders";
import { resolveCustomer } from "../customer-auth";
import { saveCard } from "../saved-cards";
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

  /** The app's signed-in guest (the guest worker passes Authorization on), looked up for rewards and online payments. */
  const guestOf = (c: Ctx): GuestLookup => async (organizationId) => {
    const token = c.req.header("authorization")?.match(/^Bearer (.+)$/i)?.[1] ?? null;
    const who = await resolveCustomer(db, organizationId, token);
    return who ? { customerId: who.customer.id, phone: who.customer.phone, email: who.customer.email ?? null } : null;
  };

  app.post("/public/orders/quote", async (c) => {
    c.header("Cache-Control", "no-store");
    const b = await guestBody(c);
    const quote = await service(b.lang, () => quoteGuestOrder(db, store, quoter, b, new Date(), guestOf(c)));
    // payOnline only when it's offered, so older checkouts see the same answer as before.
    return c.json(deps.payments ? { ...quote, payOnline: true, payMethods: deps.payments.provider.methods } : quote);
  });

  app.post("/public/orders", async (c) => {
    c.header("Cache-Control", "no-store");
    const b = await guestBody(c);
    // Paying online: nothing is ordered yet. The guest opens checkoutUrl, and the order goes in once
    // the provider confirms the money (POST /public/payments/:provider/callback).
    if (b.payment === "online") {
      const checkout = await service(b.lang, () => startGuestPayment(db, store, quoter, deps.payments, deps.guestBaseUrl, b, new Date(), guestOf(c)));
      return c.json(checkout, 202);
    }
    const r = await service(b.lang, () => placeGuestOrder(db, store, quoter, b, new Date(), guestOf(c)));
    // trackToken opens GET /track/:token (delivery orders once Dispatch is on); trackUrl is the same as a web page.
    const trackUrl = r.trackToken && deps.trackBaseUrl ? `${deps.trackBaseUrl.replace(/\/$/, "")}/t/${r.trackToken}` : null;
    return c.json({ number: r.number, subtotal: r.subtotal, discount: r.discount, deliveryFee: r.deliveryFee, total: r.total, placedAt: r.placedAt, trackToken: r.trackToken, trackUrl }, 201);
  });

  /* ----- paying online ----- */

  const trackUrlOf = (token: string | null) => (token && deps.trackBaseUrl ? `${deps.trackBaseUrl.replace(/\/$/, "")}/t/${token}` : null);

  /** The guest, back from the checkout (or waiting on it): paid with the order, failed, or still pending. */
  app.get("/public/payments/:id", async (c) => {
    c.header("Cache-Control", "no-store");
    const s = await service(c.req.query("lang"), () => guestPaymentStatus(db, c.req.param("id")));
    return c.json({ ...s, order: s.order ? { ...s.order, trackUrl: trackUrlOf(s.order.trackToken) } : null });
  });

  /**
   * The provider's server-to-server callback: the only thing that marks a payment paid. Its signature
   * is checked first; anything else is refused without a word about why.
   */
  app.post("/public/payments/:provider/callback", async (c) => {
    const provider = deps.payments?.provider;
    if (!provider || provider.name !== c.req.param("provider") || provider.name === "test") return c.json({ error: "Not found" }, 404);
    const event = await provider.verifyCallback(c.req.raw);
    if (!event) return c.json({ error: "Bad signature" }, 401);
    if (event === "ack") return c.json({ ok: true });
    if ("kind" in event) {
      // A saved card: kept on the guest's account when they were signed in.
      const cardId = await saveCard(db, provider.name, event);
      return c.json({ ok: true, saved: cardId != null });
    }
    const row = await settlePayment(db, { id: event.paymentId, provider: provider.name, providerRef: event.providerRef }, event);
    if (!row) console.error(`Payment callback for unknown ${provider.name} ref ${event.providerRef} / ${event.paymentId}`);
    // 200 either way, or the provider keeps retrying a payment we will never know.
    return c.json({ ok: true, state: row?.state ?? null });
  });

  /** The test provider's checkout page (staging only): Pay or Decline, then back to the menu. */
  const testOnly = (c: Ctx) => (deps.payments?.provider.name === "test" ? null : c.json({ error: "Not found" }, 404));
  app.get("/public/payments/test/:id", async (c) => {
    const off = testOnly(c);
    if (off) return off;
    const s = await service("en", () => guestPaymentStatus(db, c.req.param("id")));
    c.header("Cache-Control", "no-store");
    return c.html(testCheckoutPage(c.req.param("id"), s.total, s.state));
  });
  app.post("/public/payments/test/:id", async (c) => {
    const off = testOnly(c);
    if (off) return off;
    const form = await c.req.parseBody().catch(() => ({}) as Record<string, unknown>);
    const done = await settleTestPayment(db, c.req.param("id"), form.result === "paid");
    if (!done) return c.json({ error: "Payment not found" }, 404);
    return c.redirect(done.returnUrl, 303);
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

const esc = (t: string) => t.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

/** A plain page standing in for the provider's checkout. Says plainly it is a test: no card is asked for. */
function testCheckoutPage(id: string, total: number, state: string): string {
  const amount = (total / 100).toFixed(2);
  const open = state === "pending" || state === "failed";
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test payment · دفع تجريبي</title>
<style>body{font-family:system-ui,sans-serif;max-width:420px;margin:40px auto;padding:0 16px;text-align:center}button{display:block;width:100%;padding:14px;margin:10px 0;font-size:17px;border-radius:10px;border:0}.pay{background:#111;color:#fff}.no{background:#eee}</style></head>
<body><h1>دفع تجريبي · Test payment</h1><p>لن يتم خصم أي مبلغ. No money is taken.</p><p><strong>${esc(amount)} EGP</strong></p>
${open ? `<form method="post" action="/api/public/payments/test/${esc(encodeURIComponent(id))}"><button class="pay" name="result" value="paid">ادفع · Pay</button><button class="no" name="result" value="failed">ارفض · Decline</button></form>` : `<p>${esc(state)}</p>`}
</body></html>`;
}
