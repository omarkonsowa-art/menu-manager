import { and, desc, eq, isNotNull, lte, sql } from "drizzle-orm";
import { newId, type CrumbEvent } from "@crumb/core";
import { schema, type Db } from "@menu/db";

const { loyaltyPrograms, loyaltyEntries, coreOrders, branches } = schema;

/*
 * Crumb Loyalty: guests earn points on their orders, matched by phone through Core customers, so
 * phone and WhatsApp orders count as much as app orders. Ordering on consecutive days builds a
 * streak that multiplies the points. Points land when an order is delivered (or
 * its source reports it completed) and come back off when it's cancelled. Every change is a row in
 * loyalty.entries; a guest's balance is their sum. Loyalty only reads Core: it reacts to Core and
 * Dispatch events as they're recorded (recordEvents), in the same transaction.
 */

export type LoyaltyProgram = typeof loyaltyPrograms.$inferSelect;

/** The streak multiplier (percent, 100 = x1) for an order that makes `streakDays` days in a row. */
export function multiplierPct(program: Pick<LoyaltyProgram, "streakStepPct" | "streakMaxPct">, streakDays: number): number {
  if (program.streakStepPct <= 0) return 100;
  return Math.max(100, Math.min(program.streakMaxPct, 100 + program.streakStepPct * (Math.max(1, streakDays) - 1)));
}

/**
 * Points an order earns: food after discounts (never the delivery fee) in pounds, times the rate,
 * times the streak multiplier, rounded down to whole points. Integer maths, so 7.493 stays exact.
 */
export function pointsFor(program: Pick<LoyaltyProgram, "earnRateMilli">, order: { subtotal: number; discount: number }, multiplier = 100): number {
  const food = Math.max(0, order.subtotal - order.discount);
  return Math.floor((food * Math.max(0, program.earnRateMilli) * multiplier) / 10_000_000);
}

/** The calendar day (YYYY-MM-DD) an instant falls on in a timezone. */
export function localDay(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

const dayBefore = (day: string) => new Date(Date.parse(`${day}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * How many days in a row the guest has ordered, counting `day`: another earning order the same day
 * shares its streak, one the day before extends it, anything older starts again at 1.
 */
async function streakOn(db: Db, customerId: string, day: string): Promise<number> {
  const [last] = await db
    .select({ day: loyaltyEntries.day, streakDays: loyaltyEntries.streakDays })
    .from(loyaltyEntries)
    .where(and(eq(loyaltyEntries.customerId, customerId), eq(loyaltyEntries.kind, "earn"), lte(loyaltyEntries.day, day), isNotNull(loyaltyEntries.streakDays)))
    .orderBy(desc(loyaltyEntries.day))
    .limit(1);
  if (!last?.day || last.streakDays == null) return 1;
  if (last.day === day) return last.streakDays;
  return last.day === dayBefore(day) ? last.streakDays + 1 : 1;
}

/** When points earned at `from` lapse, or null when the program's points never do. */
export function expiryOf(program: Pick<LoyaltyProgram, "expiryMonths">, from: Date): Date | null {
  if (program.expiryMonths == null) return null;
  const at = new Date(from);
  at.setUTCMonth(at.getUTCMonth() + program.expiryMonths);
  return at;
}

export async function programOf(db: Db, organizationId: string): Promise<LoyaltyProgram | null> {
  const [row] = await db.select().from(loyaltyPrograms).where(eq(loyaltyPrograms.organizationId, organizationId));
  return row ?? null;
}

/**
 * Credits an order's points to its customer, once. Nothing happens when the organization has no
 * running program, the order has no customer or was cancelled, or it already earned.
 */
export async function earnForOrder(db: Db, orderId: string, now = new Date()): Promise<number> {
  const [order] = await db.select().from(coreOrders).where(eq(coreOrders.id, orderId));
  if (!order?.customerId || order.commercialState === "cancelled") return 0;
  const program = await programOf(db, order.organizationId);
  if (!program?.enabled) return 0;
  const [branch] = await db.select({ timezone: branches.timezone }).from(branches).where(eq(branches.id, order.branchId));
  // The day the guest ordered, where they ordered, not when the driver got there.
  const day = localDay(order.placedAt, branch?.timezone ?? "Africa/Cairo");
  const streakDays = await streakOn(db, order.customerId, day);
  const multiplier = multiplierPct(program, streakDays);
  const points = pointsFor(program, order, multiplier);
  if (points <= 0) return 0;
  const inserted = await db
    .insert(loyaltyEntries)
    .values({ id: newId("loyaltyEntry"), organizationId: order.organizationId, customerId: order.customerId, orderId, kind: "earn", points, day, streakDays, multiplierPct: multiplier, expiresAt: expiryOf(program, now), actorKind: "system", actorId: "loyalty", createdAt: now })
    .onConflictDoNothing()
    .returning({ id: loyaltyEntries.id });
  return inserted.length ? points : 0;
}

/** Takes an order's earned points back off when it's cancelled, once. The balance may dip below zero if they were spent. */
export async function reverseForOrder(db: Db, orderId: string, reason: string | null, now = new Date()): Promise<number> {
  const [earned] = await db.select().from(loyaltyEntries).where(and(eq(loyaltyEntries.orderId, orderId), eq(loyaltyEntries.kind, "earn")));
  if (!earned) return 0;
  const inserted = await db
    .insert(loyaltyEntries)
    .values({ id: newId("loyaltyEntry"), organizationId: earned.organizationId, customerId: earned.customerId, orderId, kind: "reverse", points: -earned.points, reason, actorKind: "system", actorId: "loyalty", createdAt: now })
    .onConflictDoNothing()
    .returning({ id: loyaltyEntries.id });
  return inserted.length ? earned.points : 0;
}

/** A customer's points right now. */
export async function balanceOf(db: Db, customerId: string): Promise<number> {
  const [row] = await db.select({ points: sql<number>`coalesce(sum(${loyaltyEntries.points}), 0)::int` }).from(loyaltyEntries).where(eq(loyaltyEntries.customerId, customerId));
  return row?.points ?? 0;
}

/**
 * Loyalty's reaction to recorded events: a delivered order or one its source reports completed
 * earns; a cancelled one gives its points back. Other events are ignored without touching the database.
 */
export async function onLoyaltyEvents(db: Db, events: CrumbEvent[]): Promise<void> {
  for (const e of events) {
    const after = (e.after ?? {}) as { outcome?: string; state?: string };
    const at = new Date(e.occurredAt);
    if (e.type === "DELIVERY_COMPLETED" && after.outcome === "delivered") await earnForOrder(db, e.entityId, at);
    else if ((e.type === "ORDER_CREATED" || e.type === "ORDER_UPDATED") && after.state === "completed") await earnForOrder(db, e.entityId, at);
    else if (e.type === "ORDER_CANCELLED") await reverseForOrder(db, e.entityId, e.reason ?? "Order cancelled", at);
  }
}

/* ---------------------------------------------------------------- program settings */

/** A program's rules as the dashboard edits them; the defaults are what an organization starts with. */
export const PROGRAM_DEFAULTS = { enabled: false, earnRateMilli: 1000, streakStepPct: 10, streakMaxPct: 150, redeemPoints: 1000, redeemValue: 1000, minRedeem: 1000, expiryMonths: 12 as number | null };
export type ProgramRules = typeof PROGRAM_DEFAULTS;

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** The organization's rules, or the defaults (switched off) when it hasn't set any. */
export async function programRules(db: Db, organizationId: string): Promise<ProgramRules> {
  const p = await programOf(db, organizationId);
  if (!p) return { ...PROGRAM_DEFAULTS };
  const { organizationId: _o, createdAt: _c, updatedAt: _u, ...rules } = p;
  return rules;
}

/** Checks a full or partial change against the current rules, and returns the rules after it. */
export function checkRules(current: ProgramRules, body: Record<string, unknown>): ProgramRules {
  const next = { ...current };
  const whole = (key: Exclude<keyof ProgramRules, "enabled" | "expiryMonths">, min: number, max: number, label: string) => {
    if (body[key] === undefined) return;
    const v = body[key];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw fail(400, `${label} must be a whole number from ${min} to ${max}`);
    next[key] = v;
  };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== "boolean") throw fail(400, "enabled must be true or false");
    next.enabled = body.enabled;
  }
  whole("earnRateMilli", 0, 1_000_000, "Points per pound (in thousandths)");
  whole("streakStepPct", 0, 100, "The streak step");
  whole("streakMaxPct", 100, 500, "The streak cap");
  whole("redeemPoints", 1, 10_000_000, "Points per reward step");
  whole("redeemValue", 1, 10_000_000, "Money off per reward step");
  whole("minRedeem", 1, 10_000_000, "The fewest points to spend");
  if (body.expiryMonths !== undefined) {
    const v = body.expiryMonths;
    if (v !== null && (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 120)) throw fail(400, "Points expire after 1 to 120 months, or never (null)");
    next.expiryMonths = v as number | null;
  }
  return next;
}

/** Saves the organization's rules; returns them before and after. */
export async function saveRules(db: Db, organizationId: string, body: Record<string, unknown>) {
  const before = await programRules(db, organizationId);
  const after = checkRules(before, body);
  await db
    .insert(loyaltyPrograms)
    .values({ organizationId, ...after })
    .onConflictDoUpdate({ target: loyaltyPrograms.organizationId, set: { ...after, updatedAt: new Date() } });
  return { before, after };
}

/* ---------------------------------------------------------------- a guest's points */

export interface StreakNow {
  /** Days in a row so far, still alive (ordered today or yesterday); 0 when there's no streak. */
  days: number;
  /** Whether today already counts. */
  today: boolean;
  /** The multiplier the guest's next order today gets (100 = x1). */
  nextMultiplierPct: number;
}

/** Where a guest's streak stands on `today` (their last earning day and its streak). */
export function streakNow(program: Pick<LoyaltyProgram, "streakStepPct" | "streakMaxPct">, last: { day: string; streakDays: number } | null, today: string): StreakNow {
  if (last && last.day === today) return { days: last.streakDays, today: true, nextMultiplierPct: multiplierPct(program, last.streakDays) };
  if (last && last.day === dayBefore(today)) return { days: last.streakDays, today: false, nextMultiplierPct: multiplierPct(program, last.streakDays + 1) };
  return { days: 0, today: false, nextMultiplierPct: 100 };
}

const RECENT_ENTRIES = 50;

/**
 * A guest's points for the app and for staff: balance, what it's worth, streak, the program's
 * rules and the latest ledger rows with their order numbers.
 */
export async function pointsSummary(db: Db, organizationId: string, customerId: string, now = new Date(), timeZone = "Africa/Cairo") {
  const rules = await programRules(db, organizationId);
  const balance = await balanceOf(db, customerId);
  const [last] = await db
    .select({ day: loyaltyEntries.day, streakDays: loyaltyEntries.streakDays })
    .from(loyaltyEntries)
    .where(and(eq(loyaltyEntries.customerId, customerId), eq(loyaltyEntries.kind, "earn"), isNotNull(loyaltyEntries.day)))
    .orderBy(desc(loyaltyEntries.day))
    .limit(1);
  const rows = await db
    .select({ entry: loyaltyEntries, orderRef: coreOrders.externalRef })
    .from(loyaltyEntries)
    .leftJoin(coreOrders, eq(coreOrders.id, loyaltyEntries.orderId))
    .where(eq(loyaltyEntries.customerId, customerId))
    .orderBy(desc(loyaltyEntries.createdAt))
    .limit(RECENT_ENTRIES);
  return {
    enabled: rules.enabled,
    balance,
    /** Money off the balance is worth now, in minor units (0 below the minimum). */
    worth: balance >= rules.minRedeem ? Math.floor((balance * rules.redeemValue) / rules.redeemPoints) : 0,
    streak: streakNow(rules, last?.day && last.streakDays != null ? { day: last.day, streakDays: last.streakDays } : null, localDay(now, timeZone)),
    rules: { earnRateMilli: rules.earnRateMilli, streakStepPct: rules.streakStepPct, streakMaxPct: rules.streakMaxPct, redeemPoints: rules.redeemPoints, redeemValue: rules.redeemValue, minRedeem: rules.minRedeem, expiryMonths: rules.expiryMonths },
    entries: rows.map(({ entry: e, orderRef }) => ({ id: e.id, kind: e.kind, points: e.points, orderId: e.orderId, orderRef, day: e.day, streakDays: e.streakDays, multiplierPct: e.multiplierPct, expiresAt: e.expiresAt, reason: e.reason, createdAt: e.createdAt })),
  };
}
