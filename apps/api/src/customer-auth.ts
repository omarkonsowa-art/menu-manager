import { and, count, desc, eq, gt, gte, isNull } from "drizzle-orm";
import { schema, type Db } from "@menu/db";
import { newId, sha256 } from "./ids";
import { phoneKey } from "./orders";
import { newSecret } from "./auth/sessions";

const { coreCustomers, coreCustomerCodes, coreCustomerSessions } = schema;

/**
 * Phone sign-in for the guest apps: the guest types a mobile number, gets a six-digit code by SMS or
 * WhatsApp, and types it back. One customer per organization and phone (the same row orders use), so an
 * account sees the orders placed with that number from any channel.
 *
 * Sending costs money, so nothing is sent until a provider is set up (CodeSender). Until then the API
 * runs in test mode on staging only: the code comes back in the answer for the app to show.
 */

export type CodeChannel = "sms" | "whatsapp";

/** Sends a code. A provider (SMS or WhatsApp) implements this once Omar picks one. */
export interface CodeSender {
  channels: CodeChannel[];
  /** Sends by `channel` when it can; returns the channel it actually used (a fallback may differ). */
  send(to: { phone: string; phoneKey: string }, code: string, channel: CodeChannel, lang: "ar" | "en"): Promise<CodeChannel | void>;
}

export interface SignInConfig {
  /** Real sending. Missing: test mode if testMode, otherwise phone sign-in answers 503. */
  sender?: CodeSender | null;
  /** Staging only (stagingFlagOn): the code is returned instead of sent. */
  testMode?: boolean;
}

export const CODE_MINUTES = 10;
export const CODE_TRIES = 5;
/** A new code for the same number no sooner than this. */
export const RESEND_SECONDS = 30;
/** Codes per number per hour, and per address per hour (stops someone running up SMS costs). */
export const CODES_PER_PHONE_HOUR = 5;
export const CODES_PER_IP_HOUR = 20;
export const CUSTOMER_SESSION_DAYS = 180;

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** Egyptian mobiles today (20 1x xxxxxxxx), and other international numbers of a sane length. */
export function mobileKey(phone: unknown): string | null {
  if (typeof phone !== "string") return null;
  const key = phoneKey(phone);
  if (!key || key.length < 10 || key.length > 15) return null;
  if (key.startsWith("20") && !/^201[0125]\d{8}$/.test(key)) return null;
  return key;
}

const sixDigits = () => String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");
const codeHash = (id: string, code: string) => sha256(`${id}:${code}`);

export interface StartAnswer {
  channel: CodeChannel | "test";
  /** Seconds until the code stops working. */
  expiresIn: number;
  /** Seconds before another code can be asked for. */
  resendIn: number;
  /** Test mode only: the code, for the app to show. Never set when a provider sends it. */
  testCode?: string;
}

/** Makes and sends a code for a number. */
export async function startSignIn(
  db: Db,
  config: SignInConfig,
  organizationId: string,
  input: { phone?: unknown; channel?: unknown; lang?: unknown },
  ip: string | null,
  now = new Date(),
): Promise<StartAnswer> {
  const key = mobileKey(input.phone);
  if (!key) throw fail(400, "Type a mobile number");
  const sender = config.sender ?? null;
  if (!sender && !config.testMode) throw fail(503, "Phone sign-in isn't switched on yet");
  const lang = input.lang === "en" ? "en" : "ar";
  const asked = input.channel === "whatsapp" || input.channel === "sms" ? input.channel : null;
  let channel: CodeChannel | "test" = !sender ? "test" : asked && sender.channels.includes(asked) ? asked : sender.channels[0]!;

  const hourAgo = new Date(now.getTime() - 3_600_000);
  const [last] = await db
    .select({ createdAt: coreCustomerCodes.createdAt })
    .from(coreCustomerCodes)
    .where(and(eq(coreCustomerCodes.organizationId, organizationId), eq(coreCustomerCodes.phoneKey, key)))
    .orderBy(desc(coreCustomerCodes.createdAt))
    .limit(1);
  if (last && now.getTime() - last.createdAt.getTime() < RESEND_SECONDS * 1000) throw fail(429, "Wait a few seconds before asking for another code");
  const [perPhone] = await db
    .select({ n: count() })
    .from(coreCustomerCodes)
    .where(and(eq(coreCustomerCodes.organizationId, organizationId), eq(coreCustomerCodes.phoneKey, key), gte(coreCustomerCodes.createdAt, hourAgo)));
  if ((perPhone?.n ?? 0) >= CODES_PER_PHONE_HOUR) throw fail(429, "Too many codes for this number. Try again in an hour");
  if (ip) {
    const [perIp] = await db.select({ n: count() }).from(coreCustomerCodes).where(and(eq(coreCustomerCodes.ip, ip), gte(coreCustomerCodes.createdAt, hourAgo)));
    if ((perIp?.n ?? 0) >= CODES_PER_IP_HOUR) throw fail(429, "Too many codes from this connection. Try again later");
  }

  // Older unused codes for the number stop working.
  await db
    .update(coreCustomerCodes)
    .set({ usedAt: now })
    .where(and(eq(coreCustomerCodes.organizationId, organizationId), eq(coreCustomerCodes.phoneKey, key), isNull(coreCustomerCodes.usedAt)));
  const id = newId("code");
  const code = sixDigits();
  await db.insert(coreCustomerCodes).values({
    id,
    organizationId,
    phoneKey: key,
    codeHash: await codeHash(id, code),
    channel,
    ip,
    expiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000),
    createdAt: now,
  });
  if (sender && channel !== "test") {
    try {
      const used = await sender.send({ phone: `+${key}`, phoneKey: key }, code, channel, lang);
      if (used && used !== channel) {
        channel = used;
        await db.update(coreCustomerCodes).set({ channel }).where(eq(coreCustomerCodes.id, id));
      }
    } catch (err) {
      console.error("sign-in code not sent", err instanceof Error ? err.message : err);
      await db.update(coreCustomerCodes).set({ usedAt: now }).where(eq(coreCustomerCodes.id, id));
      throw fail(502, "The code couldn't be sent. Try again");
    }
  }
  return { channel, expiresIn: CODE_MINUTES * 60, resendIn: RESEND_SECONDS, ...(channel === "test" ? { testCode: code } : {}) };
}

export interface CustomerProfile {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
}

const profile = (c: typeof coreCustomers.$inferSelect): CustomerProfile => ({ id: c.id, name: c.name, phone: c.phone ?? `+${c.phoneKey}`, email: c.email });

/**
 * Checks a code. On a match: finds or makes the customer for the number and opens a session.
 * `isNew` means the app should ask for a name before ordering.
 */
export async function verifySignIn(
  db: Db,
  organizationId: string,
  input: { phone?: unknown; code?: unknown },
  now = new Date(),
): Promise<{ token: string; expiresAt: Date; customer: CustomerProfile; isNew: boolean }> {
  const key = mobileKey(input.phone);
  if (!key) throw fail(400, "Type a mobile number");
  const code = typeof input.code === "string" ? input.code.replace(/\D/g, "") : "";
  if (code.length !== 6) throw fail(400, "Type the 6-digit code");

  const [row] = await db
    .select()
    .from(coreCustomerCodes)
    .where(and(eq(coreCustomerCodes.organizationId, organizationId), eq(coreCustomerCodes.phoneKey, key), isNull(coreCustomerCodes.usedAt), gt(coreCustomerCodes.expiresAt, now)))
    .orderBy(desc(coreCustomerCodes.createdAt))
    .limit(1);
  if (!row) throw fail(410, "This code has expired. Ask for a new one");
  if (row.attempts >= CODE_TRIES) throw fail(429, "Too many wrong tries. Ask for a new code");
  if ((await codeHash(row.id, code)) !== row.codeHash) {
    const tries = row.attempts + 1;
    await db.update(coreCustomerCodes).set({ attempts: tries, ...(tries >= CODE_TRIES ? { usedAt: now } : {}) }).where(eq(coreCustomerCodes.id, row.id));
    throw fail(tries >= CODE_TRIES ? 429 : 401, tries >= CODE_TRIES ? "Too many wrong tries. Ask for a new code" : "That code isn't right");
  }
  // Used once only: the update matches only while it is still unused.
  const used = await db
    .update(coreCustomerCodes)
    .set({ usedAt: now })
    .where(and(eq(coreCustomerCodes.id, row.id), isNull(coreCustomerCodes.usedAt)))
    .returning({ id: coreCustomerCodes.id });
  if (!used.length) throw fail(410, "This code has expired. Ask for a new one");

  let [customer] = await db.select().from(coreCustomers).where(and(eq(coreCustomers.organizationId, organizationId), eq(coreCustomers.phoneKey, key)));
  if (!customer) {
    [customer] = await db
      .insert(coreCustomers)
      .values({ id: newId("customer"), organizationId, phone: `+${key}`, phoneKey: key })
      .onConflictDoNothing()
      .returning();
    if (!customer) [customer] = await db.select().from(coreCustomers).where(and(eq(coreCustomers.organizationId, organizationId), eq(coreCustomers.phoneKey, key)));
  }
  const token = newSecret();
  const expiresAt = new Date(now.getTime() + CUSTOMER_SESSION_DAYS * 86_400_000);
  await db.insert(coreCustomerSessions).values({ tokenHash: await sha256(token), organizationId, customerId: customer!.id, expiresAt, createdAt: now });
  return { token, expiresAt, customer: profile(customer!), isNew: !customer!.name };
}

/** The customer behind an app token, within the brand's organization, or null. */
export async function resolveCustomer(db: Db, organizationId: string, token: string | null | undefined, now = new Date()) {
  if (!token) return null;
  const tokenHash = await sha256(token);
  const [row] = await db
    .select({ customer: coreCustomers, lastSeenAt: coreCustomerSessions.lastSeenAt })
    .from(coreCustomerSessions)
    .innerJoin(coreCustomers, eq(coreCustomers.id, coreCustomerSessions.customerId))
    .where(and(eq(coreCustomerSessions.tokenHash, tokenHash), eq(coreCustomerSessions.organizationId, organizationId), isNull(coreCustomerSessions.revokedAt), gt(coreCustomerSessions.expiresAt, now)));
  if (!row) return null;
  // At most one write a day per session.
  if (!row.lastSeenAt || now.getTime() - row.lastSeenAt.getTime() > 86_400_000) await db.update(coreCustomerSessions).set({ lastSeenAt: now }).where(eq(coreCustomerSessions.tokenHash, tokenHash));
  return { tokenHash, customer: profile(row.customer) };
}

/** Name (and optional email) from the "create account" step or the account page. */
export async function updateCustomer(db: Db, customerId: string, input: { name?: unknown; email?: unknown }): Promise<CustomerProfile> {
  const set: { name?: string; email?: string | null; updatedAt: Date } = { updatedAt: new Date() };
  if (input.name !== undefined) {
    const name = typeof input.name === "string" ? input.name.trim().replace(/\s+/g, " ") : "";
    if (name.length < 2 || name.length > 60) throw fail(400, "Type your name");
    set.name = name;
  }
  if (input.email !== undefined) {
    const email = typeof input.email === "string" ? input.email.trim() : "";
    if (email && (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) throw fail(400, "Type a valid email, or leave it empty");
    set.email = email || null;
  }
  const [c] = await db.update(coreCustomers).set(set).where(eq(coreCustomers.id, customerId)).returning();
  if (!c) throw fail(404, "Account not found");
  return profile(c);
}

export async function signOutCustomer(db: Db, tokenHash: string) {
  await db.update(coreCustomerSessions).set({ revokedAt: new Date() }).where(eq(coreCustomerSessions.tokenHash, tokenHash));
}
