/**
 * Online payments for guest orders (card, mobile wallet, Apple Pay) through a payment provider.
 *
 * The guest is sent to the provider's hosted checkout page, so card numbers never touch Crumb and
 * Apple Pay works in Safari and inside the iPhone app without Apple certificates of our own. The
 * provider then calls back (server to server); that callback, checked by its signature, is the only
 * thing that marks a payment paid. The guest's return to the menu only reads the result.
 *
 * Providers:
 *  - paymob: Paymob Egypt (Intention API, HMAC-SHA512 callbacks). Secrets, set with
 *    `wrangler secret put`: PAYMOB_SECRET_KEY, PAYMOB_PUBLIC_KEY, PAYMOB_HMAC_SECRET, and
 *    PAYMOB_INTEGRATION_IDS: the account's integration id for each way to pay the guest may pick,
 *    as method:id pairs, e.g. "card:123,apple_pay:456,wallet:321" (a bare id means card).
 *    Only the methods listed are offered. Paymob's test-mode keys and ids work the same way, free.
 *  - test: a page of our own with Pay and Decline buttons. Free, staging only (PAYMENTS_TEST_MODE=on,
 *    never on a production address).
 * Neither configured: online payment is off and guests pay cash as before.
 *
 * Saved cards: when a signed-in guest ticks "save card", Paymob calls back with a card token (TOKEN);
 * we keep it on the guest's account (core.saved_cards) and pass it back as card_tokens next time, so
 * Paymob's fields show that card ready to pay. Refunds: staff with orders.refund give money back
 * through the provider (refund); refunds made in Paymob's own dashboard come back as callbacks.
 */
import { phoneKey } from "./orders";

/** The ways to pay online a guest can pick in our checkout. */
export const PAY_METHODS = ["card", "apple_pay", "wallet"] as const;
export type PayMethod = (typeof PAY_METHODS)[number];
/** Paid in our own checkout with the provider's embedded fields; the others go through its page. */
export const EMBEDDED_METHODS: readonly PayMethod[] = ["card", "apple_pay"];

export interface CheckoutRequest {
  /** What the guest picked; the provider offers only that. */
  method: PayMethod;
  /** Our payment id: sent as the provider's merchant reference, so callbacks find the payment even without providerRef. */
  paymentId: string;
  /** Minor units (piastres). */
  amount: number;
  currency: string;
  customer: { name: string; phone: string; email?: string | null };
  /** Saved cards (the provider's tokens) the guest may pay with, the one they picked first. */
  cardTokens?: string[];
  items: { name: string; amount: number; quantity: number }[];
  /** Where the guest lands after paying or giving up. */
  returnUrl: string;
  /** Where the provider sends the server-to-server callback. */
  notifyUrl: string;
}

export interface Checkout {
  /** The provider's reference for this checkout, matched against its callbacks. */
  providerRef: string;
  /** The hosted page the guest opens to pay (also the fallback, and the way for wallets). */
  checkoutUrl: string;
  /**
   * For paying inside our own checkout instead (Paymob Pixel on the web, Paymob's native SDK in the
   * app): the public key and this checkout's one-time secret. Card details go into the provider's own
   * fields, never through Crumb. Missing for the test provider.
   */
  embed?: { provider: string; publicKey: string; clientSecret: string };
}

/** What a verified callback says. */
export interface PaymentEvent {
  providerRef: string | null;
  paymentId: string | null;
  /** refunded: money given back (amount is the refund; transactionRef the refund's own transaction). */
  outcome: "paid" | "failed" | "pending" | "refunded";
  /** Minor units, as charged. */
  amount: number;
  currency: string;
  transactionRef: string | null;
  method: string | null;
  reason: string | null;
}

/** A card the guest asked the provider to keep, from its signed callback. */
export interface CardSaved {
  kind: "card";
  /** The checkout it was saved in (same as Checkout.providerRef), which says whose card it is. */
  providerRef: string;
  token: string;
  brand: string | null;
  last4: string;
  expMonth: number | null;
  expYear: number | null;
}

export interface Refund {
  /** The provider's id for the refund itself. */
  ref: string;
  amount: number;
}

export interface PaymentProvider {
  readonly name: string;
  /** The ways to pay this provider is set up for, in the order the checkout lists them. */
  readonly methods: readonly PayMethod[];
  createCheckout(req: CheckoutRequest): Promise<Checkout>;
  /**
   * The callback's event: a payment outcome, a saved card, or "ack" for a genuine callback with nothing
   * to do; null when its signature doesn't check out (never trust it then).
   */
  verifyCallback(request: Request): Promise<PaymentEvent | CardSaved | "ack" | null>;
  /** Gives back amount (minor units) of a paid transaction. Throws with a message staff can read. */
  refund(transactionRef: string, amount: number): Promise<Refund>;
}

export interface PaymentsConfig {
  provider: PaymentProvider;
  /** Public origin that reaches the API's /api/* (the dashboard's), for callback and test page links. */
  apiBaseUrl: string;
}

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/* ---------------------------------------------------------------- test */

/** Staging: our own page stands in for the provider; its buttons settle the payment directly. */
export function testProvider(apiBaseUrl: string): PaymentProvider {
  return {
    name: "test",
    // Every method, so staging can try the whole list; the test page stands in for each.
    methods: PAY_METHODS,
    async createCheckout(req) {
      return { providerRef: req.paymentId, checkoutUrl: `${apiBaseUrl.replace(/\/$/, "")}/api/public/payments/test/${encodeURIComponent(req.paymentId)}` };
    },
    // The test page settles in-process; nothing outside may call back for it.
    async verifyCallback() {
      return null;
    },
    // Nothing was charged, so nothing to give back: always works.
    async refund(transactionRef, amount) {
      return { ref: `${transactionRef}_refund_${Date.now().toString(36)}`, amount };
    },
  };
}

/* ---------------------------------------------------------------- Paymob */

export interface PaymobConfig {
  secretKey: string;
  publicKey: string;
  hmacSecret: string;
  /** The integration ids behind each way to pay. */
  integrations: Partial<Record<PayMethod, number[]>>;
  /** Defaults to Paymob Egypt. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** The transaction callback's fields that Paymob signs, in its order (developers.paymob.com, HMAC Transaction Callback). */
const PAYMOB_HMAC_FIELDS = [
  "amount_cents",
  "created_at",
  "currency",
  "error_occured",
  "has_parent_transaction",
  "id",
  "integration_id",
  "is_3d_secure",
  "is_auth",
  "is_capture",
  "is_refunded",
  "is_standalone_payment",
  "is_voided",
  "order.id",
  "owner",
  "pending",
  "source_data.pan",
  "source_data.sub_type",
  "source_data.type",
  "success",
] as const;

const pick = (obj: unknown, path: string): unknown => path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
const flat = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "boolean" ? (v ? "true" : "false") : String(v));

/** The card token callback's signed fields, in its order (developers.paymob.com, HMAC for Card Tokens). */
const PAYMOB_TOKEN_HMAC_FIELDS = ["card_subtype", "created_at", "email", "id", "masked_pan", "merchant_id", "order_id", "token"] as const;
export const paymobTokenSignedString = (obj: unknown) => PAYMOB_TOKEN_HMAC_FIELDS.map((f) => flat(pick(obj, f))).join("");

/** The string Paymob signs for a transaction callback's obj. */
export const paymobSignedString = (obj: unknown) => PAYMOB_HMAC_FIELDS.map((f) => flat(pick(obj, f))).join("");

export async function hmacSha512Hex(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-512" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** How the guest paid, from the callback's source_data.type (card, wallet, apple_pay...). */
const paymobMethod = (obj: unknown): string | null => {
  const type = flat(pick(obj, "source_data.type")).toLowerCase();
  const sub = flat(pick(obj, "source_data.sub_type")).toLowerCase();
  if (!type) return null;
  if (type.includes("apple") || sub.includes("apple")) return "apple_pay";
  if (type === "wallet") return "wallet";
  if (type === "card") return "card";
  return type.slice(0, 40);
};

const PLACEHOLDER_EMAIL = "no-reply@crumblabs.app";

/** +20... from what the guest typed (Paymob's examples use the international form). */
export const paymobPhone = (phone: string) => {
  const key = phoneKey(phone);
  return key ? `+${key}` : phone.trim();
};

/**
 * The order's lines for Paymob, which wants item amounts that add up to the total. Each line goes as
 * its line total with quantity 1 ("2× Brisket"), so the sum holds however Paymob reads quantity. A
 * reward or anything else that doesn't add up becomes a single line for the whole order, since Paymob
 * takes no negative amounts.
 */
export function paymobItems(items: CheckoutRequest["items"], total: number): { name: string; amount: number; quantity: number }[] {
  const lines = items.map((i) => ({ name: (i.quantity > 1 ? `${i.quantity}× ${i.name}` : i.name).slice(0, 50), amount: i.amount * i.quantity, quantity: 1 }));
  const fits = lines.length > 0 && lines.every((l) => Number.isInteger(l.amount) && l.amount > 0) && lines.reduce((n, l) => n + l.amount, 0) === total;
  return fits ? lines : [{ name: "Order", amount: total, quantity: 1 }];
}

/** Paymob's Unified Checkout page for the API's region (Egypt: eg.checkout.paymob.com, per its docs). */
const checkoutBase = (apiBase: string) => {
  const region: Record<string, string> = { "accept.paymob.com": "eg", "uae.paymob.com": "uae", "oman.paymob.com": "om", "ksa.paymob.com": "ksa" };
  const host = new URL(apiBase).host;
  return region[host] ? `https://${region[host]}.checkout.paymob.com/` : `${apiBase}/unifiedcheckout/`;
};

export function paymobProvider(cfg: PaymobConfig): PaymentProvider {
  const base = (cfg.baseUrl ?? "https://accept.paymob.com").replace(/\/$/, "");
  const doFetch = cfg.fetch ?? fetch;
  return {
    name: "paymob",
    methods: PAY_METHODS.filter((m) => cfg.integrations[m]?.length),
    async createCheckout(req) {
      const ids = cfg.integrations[req.method];
      if (!ids?.length) throw fail(400, "This way to pay isn't available here. Choose another");
      const [first, ...rest] = req.customer.name.trim().split(/\s+/);
      const body = {
        amount: req.amount,
        currency: req.currency,
        payment_methods: ids,
        items: paymobItems(req.items, req.amount),
        billing_data: {
          first_name: (first || "Guest").slice(0, 50),
          last_name: (rest.join(" ") || "NA").slice(0, 50),
          phone_number: paymobPhone(req.customer.phone),
          // Required and checked as an email; a food order has none, so ours stands in (not the guest's).
          email: req.customer.email || PLACEHOLDER_EMAIL,
          // Paymob wants the 3-letter ISO code. No postal address on a food order: NA stands in.
          country: "EGY",
          city: "NA",
          state: "NA",
          street: "NA",
          building: "NA",
          floor: "NA",
          apartment: "NA",
        },
        ...(req.cardTokens?.length ? { card_tokens: req.cardTokens.slice(0, 3) } : {}),
        special_reference: req.paymentId,
        notification_url: req.notifyUrl,
        redirection_url: req.returnUrl,
      };
      const res = await doFetch(`${base}/v1/intention/`, { method: "POST", headers: { authorization: `Token ${cfg.secretKey}`, "content-type": "application/json" }, body: JSON.stringify(body) });
      const json = (await res.json().catch(() => null)) as { client_secret?: string; intention_order_id?: number | string; id?: string } | null;
      if (!res.ok || !json?.client_secret) {
        console.error(`Paymob intention failed (${res.status}): ${JSON.stringify(json)?.slice(0, 500)}`);
        throw fail(503, "Online payment isn't available right now. Choose cash or try again");
      }
      return {
        providerRef: String(json.intention_order_id ?? json.id ?? req.paymentId),
        checkoutUrl: `${checkoutBase(base)}?publicKey=${encodeURIComponent(cfg.publicKey)}&clientSecret=${encodeURIComponent(json.client_secret)}`,
        ...(EMBEDDED_METHODS.includes(req.method) ? { embed: { provider: "paymob", publicKey: cfg.publicKey, clientSecret: json.client_secret } } : {}),
      };
    },
    async verifyCallback(request) {
      const hmac = new URL(request.url).searchParams.get("hmac")?.toLowerCase() ?? "";
      const body = (await request.json().catch(() => null)) as { type?: string; obj?: Record<string, unknown> } | null;
      if (!hmac || !body?.obj) return null;
      const obj = body.obj;
      // A saved card's token (sent to the same address when the guest ticks "save card"), checked by its own signature.
      if (body.type === "TOKEN") {
        if (!sameText(await hmacSha512Hex(cfg.hmacSecret, paymobTokenSignedString(obj)), hmac)) return null;
        const token = flat(obj.token);
        const last4 = flat(obj.masked_pan).replace(/\D/g, "").slice(-4);
        const orderId = flat(obj.order_id);
        if (!token || !orderId || last4.length !== 4) return "ack";
        const month = Number(flat(obj.expiry_month));
        const year = Number(flat(obj.expiry_year));
        return {
          kind: "card",
          providerRef: orderId,
          token,
          brand: flat(obj.card_subtype).slice(0, 40) || null,
          last4,
          expMonth: month >= 1 && month <= 12 ? month : null,
          expYear: year > 0 ? (year < 100 ? 2000 + year : year) : null,
        };
      }
      if (body.type !== "TRANSACTION") return null;
      if (!sameText(await hmacSha512Hex(cfg.hmacSecret, paymobSignedString(obj)), hmac)) return null;
      const success = obj.success === true;
      const pending = obj.pending === true;
      // A refund or void arrives as its own transaction on the same Paymob order: money given back.
      // The original transaction is also sent again, marked is_refunded or is_voided: nothing new then.
      const givesBack = obj.is_refund === true || obj.is_void === true;
      const resent = obj.is_refunded === true || obj.is_voided === true;
      const merchantRef = pick(obj, "order.merchant_order_id");
      return {
        providerRef: pick(obj, "order.id") != null ? String(pick(obj, "order.id")) : null,
        paymentId: typeof merchantRef === "string" && merchantRef ? merchantRef : null,
        outcome: givesBack ? (success ? "refunded" : "pending") : resent ? "pending" : success ? "paid" : pending ? "pending" : "failed",
        amount: Number(obj.amount_cents) || 0,
        currency: flat(obj.currency) || "EGP",
        transactionRef: obj.id != null ? String(obj.id) : null,
        method: paymobMethod(obj),
        reason: success ? null : flat(pick(obj, "data.message")).slice(0, 300) || null,
      };
    },
    // Refund API (developers.paymob.com, Manage Payment APIs > Refund): the secret key, the paid transaction, the amount.
    async refund(transactionRef, amount) {
      const res = await doFetch(`${base}/api/acceptance/void_refund/refund`, {
        method: "POST",
        headers: { authorization: `Token ${cfg.secretKey}`, "content-type": "application/json" },
        body: JSON.stringify({ transaction_id: transactionRef, amount_cents: amount }),
      });
      const json = (await res.json().catch(() => null)) as { id?: number | string; success?: boolean; pending?: boolean; message?: string; data?: { message?: string } } | null;
      if (!res.ok || !json || json.id == null || (json.success !== true && json.pending !== true)) {
        const why = json?.message || json?.data?.message || `HTTP ${res.status}`;
        console.error(`Paymob refund of ${transactionRef} failed (${res.status}): ${JSON.stringify(json)?.slice(0, 500)}`);
        throw fail(502, `Paymob didn't refund it: ${String(why).slice(0, 200)}`);
      }
      return { ref: String(json.id), amount };
    },
  };
}

/* ---------------------------------------------------------------- from env */

export interface PaymentsEnv {
  PAYMOB_SECRET_KEY?: string;
  PAYMOB_PUBLIC_KEY?: string;
  PAYMOB_HMAC_SECRET?: string;
  PAYMOB_INTEGRATION_IDS?: string;
  PAYMOB_BASE_URL?: string;
}

/**
 * Paymob once all its secrets are set; else the test page when testMode (staging flag); else off.
 * apiBaseUrl is the dashboard's address, which forwards /api/* to this Worker.
 */
export function paymentsFromEnv(env: PaymentsEnv, apiBaseUrl: string, testMode: boolean): PaymentsConfig | undefined {
  const integrations = parseIntegrations(env.PAYMOB_INTEGRATION_IDS ?? "");
  if (env.PAYMOB_SECRET_KEY && env.PAYMOB_PUBLIC_KEY && env.PAYMOB_HMAC_SECRET && Object.keys(integrations).length) {
    return { apiBaseUrl, provider: paymobProvider({ secretKey: env.PAYMOB_SECRET_KEY, publicKey: env.PAYMOB_PUBLIC_KEY, hmacSecret: env.PAYMOB_HMAC_SECRET, integrations, baseUrl: env.PAYMOB_BASE_URL }) };
  }
  return testMode ? { apiBaseUrl, provider: testProvider(apiBaseUrl) } : undefined;
}

/** "card:123,apple_pay:456,789" → { card: [123, 789], apple_pay: [456] }. Unknown methods are dropped. */
export function parseIntegrations(text: string): Partial<Record<PayMethod, number[]>> {
  const out: Partial<Record<PayMethod, number[]>> = {};
  for (const part of text.split(",")) {
    const [a, b] = part.includes(":") ? part.split(":") : ["card", part];
    const method = a!.trim() as PayMethod;
    const id = Number(b?.trim());
    if (!PAY_METHODS.includes(method) || !Number.isInteger(id) || id <= 0) continue;
    (out[method] ??= []).push(id);
  }
  return out;
}
