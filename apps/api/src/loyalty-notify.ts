import { AsyncLocalStorage } from "node:async_hooks";
import { and, count, desc, eq, gte, inArray, isNull, lte, min, sql } from "drizzle-orm";
import type { MiddlewareHandler } from "hono";
import { newId } from "@crumb/core";
import { schema, type Db } from "@menu/db";
import type { PushSender } from "./customer-push";
import type { AppEnv } from "./env";
import type { KvLike } from "./store";
import { activeConfig } from "./loyalty";

const { coreCustomerDevices, coreCustomers, loyaltyNoticePrefs, loyaltyNotifications } = schema;
export type LoyaltyNoticeKind = typeof loyaltyNotifications.$inferSelect.kind;

/*
 * Crumb Loyalty notifications (spec 15). Every notice lands in the guest's in-app inbox. It also
 * goes out as a push when the guest turned pushes on in the app (consent; off until then), hasn't
 * muted its kind, outside their quiet hours (it waits for them to end) and within a daily cap.
 * Messages say what happened and what it's worth, never pressure: no "your streak is at risk".
 *
 * Notices are written inside the change that caused them. Pushes go out after the request that
 * made them has committed (loyaltyPushes middleware), and held ones from the every-minute timer,
 * which only reads the database when KV says one is due (so Neon can still scale to zero).
 */

export const NOTICE_KINDS: LoyaltyNoticeKind[] = ["tokens", "level", "rank", "badge", "challenge", "expiring", "stamp"];
/** Pushes a guest gets in any 24 hours, at most. The inbox has everything. */
export const MAX_PUSHES_PER_DAY = 3;
export const NEXT_PUSH_KEY = "loyalty-push:next";

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
type Text = { en: string; ar: string };
const num = (n: number) => n.toLocaleString("en-US");

/** The words for each kind, in both languages. Arabic keeps numbers in bidi isolates. */
export function noticeText(kind: LoyaltyNoticeKind, d: Record<string, unknown>): { title: Text; body: Text } {
  const n = Number(d.n ?? 0);
  const name = (d.name ?? { en: "", ar: "" }) as Text;
  const xp = Number(d.xp ?? 0);
  const about = (d.description ?? { en: "", ar: "" }) as Text;
  const xpEn = xp > 0 ? ` +${num(xp)} XP.` : "";
  const xpAr = xp > 0 ? ` ⁦+${num(xp)} XP⁩.` : "";
  switch (kind) {
    case "tokens":
      return {
        title: { en: `+${num(n)} tokens`, ar: `⁦+${num(n)}⁩ توكنز` },
        body: { en: `Your order earned ${num(n)} tokens. You have ${num(Number(d.total ?? n))} to spend on rewards.`, ar: `طلبك كسبك ⁦${num(n)}⁩ توكنز. معاك ⁦${num(Number(d.total ?? n))}⁩ تصرفهم على المكافآت.` },
      };
    case "level":
      return { title: { en: `Level ${n}`, ar: `المستوى ⁦${n}⁩` }, body: { en: `You reached level ${n}. Nice one.`, ar: `وصلت للمستوى ⁦${n}⁩. برافو.` } };
    case "rank":
      return { title: { en: `You're ${name.en} now`, ar: `بقيت ${name.ar || name.en}` }, body: { en: `Welcome to ${name.en}. See what it opens up in Rewards.`, ar: `أهلًا بيك في ${name.ar || name.en}. شوف الجديد في المكافآت.` } };
    case "badge":
      return { title: { en: `New badge: ${name.en}`, ar: `شارة جديدة: ${name.ar || name.en}` }, body: { en: `${about.en || "You unlocked a badge."}${xpEn}`, ar: `${about.ar || about.en || "فتحت شارة جديدة."}${xpAr}` } };
    case "challenge":
      return { title: { en: `Challenge done: ${name.en}`, ar: `خلصت تحدي: ${name.ar || name.en}` }, body: { en: `You finished it.${xpEn}`, ar: `خلصته.${xpAr}` } };
    case "expiring":
      return {
        title: { en: `${num(n)} tokens expire ${String(d.on ?? "")}`, ar: `⁦${num(n)}⁩ توكنز بتنتهي ${String(d.onAr ?? d.on ?? "")}` },
        body: { en: "You can spend them on a reward in the app before then.", ar: "تقدر تصرفهم على مكافأة في التطبيق قبلها." },
      };
    case "stamp":
      return {
        title: { en: name.en ? `Stamp complete: ${name.en}` : "Stamp complete", ar: name.ar || name.en ? `كملت طابع: ${name.ar || name.en}` : "كملت طابع" },
        body: { en: "It's postmarked and in your passport. A new mystery stamp has started.", ar: "اتختم واتحط في جواز سفرك. بدأ طابع مفاجأة جديد." },
      };
    default:
      throw new Error(`Unknown notice kind ${String(kind)}`);
  }
}

/* ---------------------------------------------------------------- request scope */

const scope = new AsyncLocalStorage<Set<string>>();
const noteCustomer = (customerId: string) => scope.getStore()?.add(customerId);

/* ---------------------------------------------------------------- prefs */

export type NoticePrefs = { push: boolean; muted: LoyaltyNoticeKind[]; quietStart: number; quietEnd: number };
const DEFAULT_PREFS: NoticePrefs = { push: false, muted: [], quietStart: 22 * 60, quietEnd: 9 * 60 };

export async function noticePrefs(db: Db, programId: string, customerId: string): Promise<NoticePrefs> {
  const [p] = await db.select().from(loyaltyNoticePrefs).where(and(eq(loyaltyNoticePrefs.programId, programId), eq(loyaltyNoticePrefs.customerId, customerId)));
  return p ? { push: p.push, muted: p.muted, quietStart: p.quietStart, quietEnd: p.quietEnd } : { ...DEFAULT_PREFS };
}

/** Saves a guest's choices from the app. Body: any of { push, muted, quietStart, quietEnd }. */
export async function saveNoticePrefs(db: Db, programId: string, customerId: string, body: Record<string, unknown>): Promise<NoticePrefs> {
  const now = await noticePrefs(db, programId, customerId);
  const next = { ...now };
  if (body.push !== undefined) {
    if (typeof body.push !== "boolean") throw fail(400, "push is true or false");
    next.push = body.push;
  }
  if (body.muted !== undefined) {
    if (!Array.isArray(body.muted) || !body.muted.every((k) => (NOTICE_KINDS as unknown[]).includes(k))) throw fail(400, "Pick notification kinds to mute");
    next.muted = [...new Set(body.muted as LoyaltyNoticeKind[])];
  }
  for (const key of ["quietStart", "quietEnd"] as const) {
    if (body[key] === undefined) continue;
    const v = body[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v >= 24 * 60) throw fail(400, "Quiet hours are minutes after midnight, 0 to 1439");
    next[key] = v;
  }
  await db
    .insert(loyaltyNoticePrefs)
    .values({ customerId, programId, ...next })
    .onConflictDoUpdate({ target: [loyaltyNoticePrefs.programId, loyaltyNoticePrefs.customerId], set: { ...next, updatedAt: new Date() } });
  return next;
}

/** Minutes after local midnight in a time zone. */
function localMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const v = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return v("hour") * 60 + v("minute");
}

/** When a push made now may go out: now, or when the guest's quiet hours end. */
export function pushTime(prefs: Pick<NoticePrefs, "quietStart" | "quietEnd">, now: Date, timeZone: string): Date {
  const { quietStart: s, quietEnd: e } = prefs;
  if (s === e) return now;
  const m = localMinutes(now, timeZone);
  const quiet = s < e ? m >= s && m < e : m >= s || m < e;
  if (!quiet) return now;
  return new Date(now.getTime() + (((e - m + 1440) % 1440) * 60_000 - now.getUTCSeconds() * 1000 - now.getUTCMilliseconds()));
}

/* ---------------------------------------------------------------- notify */

/**
 * Tells a guest something, once per dedupeKey: into the inbox, and queued as a push when their
 * choices allow. Call inside the change that caused it.
 */
export async function notify(db: Db, programId: string, customerId: string, kind: LoyaltyNoticeKind, dedupeKey: string, data: Record<string, unknown>, now = new Date()): Promise<boolean> {
  const prefs = await noticePrefs(db, programId, customerId);
  const active = await activeConfig(db, programId);
  const pushOn = prefs.push && !prefs.muted.includes(kind);
  const { title, body } = noticeText(kind, data);
  const [row] = await db
    .insert(loyaltyNotifications)
    .values({
      id: newId("loyaltyNotice"),
      programId,
      customerId,
      kind,
      title,
      body,
      data: { kind, ...(typeof data.link === "string" ? { link: data.link } : {}), ...(typeof data.ref === "string" ? { ref: data.ref } : {}) },
      dedupeKey,
      push: pushOn ? "pending" : "off",
      sendAfter: pushOn ? pushTime(prefs, now, active?.config.timezone ?? "Africa/Cairo") : null,
      createdAt: now,
    })
    .onConflictDoNothing()
    .returning({ id: loyaltyNotifications.id });
  if (row && pushOn) noteCustomer(customerId);
  return !!row;
}

/* ---------------------------------------------------------------- inbox */

export async function guestNotices(db: Db, programId: string, customerId: string, limit = 50) {
  const list = await db.select().from(loyaltyNotifications).where(and(eq(loyaltyNotifications.programId, programId), eq(loyaltyNotifications.customerId, customerId))).orderBy(desc(loyaltyNotifications.createdAt)).limit(limit);
  const [unread] = await db.select({ n: count() }).from(loyaltyNotifications).where(and(and(eq(loyaltyNotifications.programId, programId), eq(loyaltyNotifications.customerId, customerId)), isNull(loyaltyNotifications.readAt)));
  return {
    unread: Number(unread?.n ?? 0),
    notifications: list.map((n) => ({ id: n.id, kind: n.kind, title: n.title, body: n.body, data: n.data, createdAt: n.createdAt, read: n.readAt !== null })),
  };
}

/** Marks notices read: the ids given, or all of them. */
export async function readNotices(db: Db, programId: string, customerId: string, ids: string[] | "all", now = new Date()) {
  const mine = and(and(eq(loyaltyNotifications.programId, programId), eq(loyaltyNotifications.customerId, customerId)), isNull(loyaltyNotifications.readAt));
  if (ids === "all") await db.update(loyaltyNotifications).set({ readAt: now }).where(mine);
  else if (ids.length) await db.update(loyaltyNotifications).set({ readAt: now }).where(and(mine, inArray(loyaltyNotifications.id, ids)));
}

/* ---------------------------------------------------------------- devices */

const EXPO_TOKEN = /^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,100}\]$/;
/** Phones per guest; a cap keeps one account from collecting tokens. */
const MAX_DEVICES = 5;

/**
 * The guest turned notifications on in the app: saves the phone's push token and records consent
 * (prefs.push = true). Body: { token, platform, lang }.
 */
export async function registerDevice(db: Db, programId: string, customerId: string, body: Record<string, unknown>, now = new Date()) {
  const token = typeof body.token === "string" ? body.token.trim() : "";
  if (!EXPO_TOKEN.test(token)) throw fail(400, "That push token doesn't look right");
  if (body.platform !== "ios" && body.platform !== "android") throw fail(400, "platform must be ios or android");
  const lang = body.lang === "en" ? "en" : "ar";
  const [guest] = await db.select({ organizationId: coreCustomers.organizationId }).from(coreCustomers).where(eq(coreCustomers.id, customerId));
  if (!guest) throw fail(404, "Guest not found");
  await db
    .insert(coreCustomerDevices)
    .values({ organizationId: guest.organizationId, customerId, token, platform: body.platform, lang })
    .onConflictDoUpdate({ target: [coreCustomerDevices.customerId, coreCustomerDevices.token], set: { platform: body.platform, lang, disabledAt: null, updatedAt: now } });
  // Keep the newest few: an old phone the guest stopped using drops off.
  const all = await db.select({ id: coreCustomerDevices.id }).from(coreCustomerDevices).where(and(eq(coreCustomerDevices.customerId, customerId), isNull(coreCustomerDevices.disabledAt))).orderBy(desc(coreCustomerDevices.updatedAt));
  const extra = all.slice(MAX_DEVICES).map((d) => d.id);
  if (extra.length) await db.update(coreCustomerDevices).set({ disabledAt: now }).where(inArray(coreCustomerDevices.id, extra));
  return saveNoticePrefs(db, programId, customerId, { push: true });
}

/** The guest turned notifications off: no more pushes (the inbox carries on). Forgets this phone's token if given. */
export async function pushOff(db: Db, programId: string, customerId: string, token: string | null, now = new Date()) {
  if (token) await db.update(coreCustomerDevices).set({ disabledAt: now }).where(and(eq(coreCustomerDevices.customerId, customerId), eq(coreCustomerDevices.token, token)));
  await db.update(loyaltyNotifications).set({ push: "off" }).where(and(and(eq(loyaltyNotifications.programId, programId), eq(loyaltyNotifications.customerId, customerId)), eq(loyaltyNotifications.push, "pending")));
  return saveNoticePrefs(db, programId, customerId, { push: false });
}

/* ---------------------------------------------------------------- delivery */

/**
 * Sends the pushes that are due (all guests, or only those given), at most MAX_PUSHES_PER_DAY per
 * guest in 24 hours (the rest stay in the inbox as "capped"). A token the push service calls gone
 * is disabled. Safe to run twice: a notice leaves "pending" before it is sent.
 */
export async function deliverLoyaltyPushes(db: Db, push: PushSender, now = new Date(), customerIds?: string[]): Promise<{ sent: number; capped: number }> {
  if (customerIds && !customerIds.length) return { sent: 0, capped: 0 };
  const due = await db
    .update(loyaltyNotifications)
    .set({ push: "failed", pushedAt: now })
    .where(
      and(
        eq(loyaltyNotifications.push, "pending"),
        lte(loyaltyNotifications.sendAfter, now),
        customerIds ? inArray(loyaltyNotifications.customerId, customerIds) : undefined,
        // Claimed in one statement, so two runs never send the same notice.
        inArray(loyaltyNotifications.id, db.select({ id: loyaltyNotifications.id }).from(loyaltyNotifications).where(and(eq(loyaltyNotifications.push, "pending"), lte(loyaltyNotifications.sendAfter, now))).limit(500)),
      ),
    )
    .returning();
  let sent = 0;
  let capped = 0;
  const byGuest = new Map<string, typeof due>();
  for (const n of due) byGuest.set(n.customerId, [...(byGuest.get(n.customerId) ?? []), n]);
  for (const [customerId, notices] of byGuest) {
    const [recent] = await db
      .select({ n: count() })
      .from(loyaltyNotifications)
      .where(and(eq(loyaltyNotifications.customerId, customerId), eq(loyaltyNotifications.push, "sent"), gte(loyaltyNotifications.pushedAt, new Date(now.getTime() - 86_400_000))));
    const room = Math.max(0, MAX_PUSHES_PER_DAY - Number(recent?.n ?? 0));
    // The newest go out; older ones stay in the inbox.
    const sorted = notices.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const go = room ? sorted.slice(-room) : [];
    const over = notices.filter((n) => !go.includes(n));
    if (over.length) {
      await db.update(loyaltyNotifications).set({ push: "capped" }).where(inArray(loyaltyNotifications.id, over.map((n) => n.id)));
      capped += over.length;
    }
    if (!go.length) continue;
    const devices = await db.select().from(coreCustomerDevices).where(and(eq(coreCustomerDevices.customerId, customerId), isNull(coreCustomerDevices.disabledAt)));
    if (!devices.length) continue; // stays "failed": nowhere to send
    const messages = go.flatMap((n) => devices.map((d) => ({ to: d.token, title: n.title[d.lang] || n.title.en, body: n.body[d.lang] || n.body.en, data: { type: "loyalty", id: n.id, ...n.data }, sound: "default" as const, channelId: "rewards" })));
    let tickets: Awaited<ReturnType<PushSender["expo"]>> = [];
    try {
      tickets = await push.expo(messages);
    } catch (e) {
      console.error(`Loyalty push failed: ${(e as Error).message}`);
      continue;
    }
    const gone = new Set<string>();
    const ok = new Set<string>();
    tickets.forEach((t, i) => {
      const m = messages[i]!;
      if (t.status === "ok") ok.add(String(m.data.id));
      else if (t.details?.error === "DeviceNotRegistered") gone.add(m.to);
    });
    if (gone.size) await db.update(coreCustomerDevices).set({ disabledAt: now }).where(and(eq(coreCustomerDevices.customerId, customerId), inArray(coreCustomerDevices.token, [...gone])));
    if (ok.size) await db.update(loyaltyNotifications).set({ push: "sent", pushedAt: now }).where(inArray(loyaltyNotifications.id, [...ok]));
    sent += ok.size;
  }
  return { sent, capped };
}

/** When the next held push is due, for the every-minute timer ("none" when nothing waits). Writes KV only on change. */
export async function rememberNextPush(db: Db, kv: KvLike): Promise<void> {
  const [row] = await db.select({ next: min(loyaltyNotifications.sendAfter) }).from(loyaltyNotifications).where(eq(loyaltyNotifications.push, "pending"));
  const value = row?.next ? new Date(row.next).toISOString() : "none";
  if ((await kv.get(NEXT_PUSH_KEY)) !== value) await kv.put(NEXT_PUSH_KEY, value);
}

/** True when the timer should look in the database: a held push is due, or KV doesn't know. */
export async function pushesMayBeDue(kv: KvLike, now: Date): Promise<boolean> {
  const next = await kv.get(NEXT_PUSH_KEY);
  if (next === null) return true;
  if (next === "none") return false;
  return !(Date.parse(next) > now.getTime());
}

/**
 * Around every change: collects the guests a committed change queued pushes for, then sends the
 * ones due now and tells the timer about any held for quiet hours. Never fails the change.
 */
export function loyaltyPushes(db: Db, push: PushSender | undefined, kv: KvLike): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    if (c.req.method === "GET") return next();
    const noted = new Set<string>();
    await scope.run(noted, next);
    if (c.res.status >= 400 || !noted.size) return;
    // Awaited: the database connection closes with the response.
    try {
      if (push) await deliverLoyaltyPushes(db, push, new Date(), [...noted]);
      await rememberNextPush(db, kv);
    } catch (e) {
      console.error(`Loyalty pushes after a change failed: ${(e as Error).message}`);
    }
  };
}

/** Token expiry reminders (daily): one notice per guest for tokens expiring in the next 14 days. */
export async function remindExpiringTokens(db: Db, now = new Date()): Promise<number> {
  const { loyaltyTokenLots } = schema;
  const soon = new Date(now.getTime() + 14 * 86_400_000);
  const rows = await db
    .select({ programId: loyaltyTokenLots.programId, customerId: loyaltyTokenLots.customerId, tokens: sql<string>`sum(${loyaltyTokenLots.remaining})`, first: min(loyaltyTokenLots.expiresAt) })
    .from(loyaltyTokenLots)
    .where(and(sql`${loyaltyTokenLots.remaining} > 0`, gte(loyaltyTokenLots.expiresAt, now), lte(loyaltyTokenLots.expiresAt, soon)))
    .groupBy(loyaltyTokenLots.programId, loyaltyTokenLots.customerId);
  let made = 0;
  for (const r of rows) {
    if (!r.first) continue;
    const first = new Date(r.first);
    const on = first.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Africa/Cairo" });
    const onAr = first.toLocaleDateString("ar-EG-u-nu-latn", { day: "numeric", month: "long", timeZone: "Africa/Cairo" });
    const key = `expiring:${first.toISOString().slice(0, 10)}`;
    if (await notify(db, r.programId, r.customerId, "expiring", key, { n: Number(r.tokens), on: `on ${on}`, onAr: `يوم ${onAr}`, link: "/rewards" }, now)) made++;
  }
  return made;
}
