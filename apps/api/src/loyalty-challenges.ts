import { and, asc, count, countDistinct, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { newId, type Actor } from "@crumb/core";
import { businessDay, levelFor, wholeXp, XP_SCALE } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { programBrandIds } from "./loyalty-programs";
import { activeConfig, lockMember } from "./loyalty";
import { notify } from "./loyalty-notify";

const { branches, categories, coreOrders, coreOrderItems, loyaltyChallenges, loyaltyMemberChallenges, loyaltyMembers, loyaltyOrders, loyaltyXpLedger, placements } = schema;

/*
 * Crumb Loyalty challenges (spec 9): time-boxed goals with one or more steps ("order 3 times and try
 * something from Desserts this week"). Only orders inside the challenge's dates and current period,
 * at its branches, count. Completing every step gives XP once per guest and period, never tokens
 * (spec 4.3). Like achievements, a completion stays if a later refund takes the guest back under.
 */

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const SYSTEM: Actor = { kind: "system", id: "loyalty" };

export type Challenge = typeof loyaltyChallenges.$inferSelect;
export type ChallengeStep = Challenge["steps"][number];
export const STEP_KINDS = ["orders", "spend", "dishes", "branches", "category"] as const;
export const PERIODS = ["once", "week", "month"] as const;

export interface ChallengeInput {
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  icon: string;
  steps: ChallengeStep[];
  branchIds: string[];
  period: Challenge["period"];
  minLevel: number;
  xpReward: number;
  status: Challenge["status"];
  startsAt: Date | null;
  endsAt: Date | null;
  sort: number;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const whole = (v: unknown, min: number, max: number): number | undefined => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : undefined);
const when = (v: unknown): Date | null | undefined => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v !== "string") return undefined;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? undefined : d;
};

/** Reads a challenge from a request body, checking its branches and categories belong to the organization (400). */
export async function challengeInput(db: Db, programId: string, body: Record<string, unknown>): Promise<ChallengeInput> {
  const n = (body.name ?? {}) as Record<string, unknown>;
  const d = (body.description ?? {}) as Record<string, unknown>;
  const name = { en: text(n.en, 60), ar: text(n.ar, 60) };
  if (!name.en || !name.ar) throw fail(400, "Give the challenge a name in English and Arabic");
  const description = { en: text(d.en, 300), ar: text(d.ar, 300) };
  const icon = text(body.icon, 16) || "🎯";
  const raw = Array.isArray(body.steps) ? body.steps : [];
  if (raw.length < 1 || raw.length > 5) throw fail(400, "A challenge has 1 to 5 steps");
  const steps: ChallengeStep[] = raw.map((s: unknown) => {
    const r = (s ?? {}) as Record<string, unknown>;
    if (!(STEP_KINDS as readonly string[]).includes(r.kind as string)) throw fail(400, "Pick what each step counts");
    const target = whole(r.target, 1, 100_000_000);
    if (target === undefined) throw fail(400, "Each step's goal is a whole number, 1 or more");
    const kind = r.kind as ChallengeStep["kind"];
    if (kind !== "category") return { kind, target };
    if (typeof r.categoryId !== "string" || !r.categoryId) throw fail(400, "Pick the menu section for the step");
    return { kind, target, categoryId: r.categoryId };
  });
  const categoryIds = [...new Set(steps.map((s) => s.categoryId).filter((x): x is string => !!x))];
  if (categoryIds.length) {
    const found = await db.select({ id: categories.id }).from(categories).where(and(inArray(categories.id, categoryIds), inArray(categories.brandId, await programBrandIds(db, programId))));
    if (found.length !== categoryIds.length) throw fail(400, "That menu section isn't in this organization");
  }
  const branchIds = Array.isArray(body.branchIds) ? [...new Set(body.branchIds.filter((x): x is string => typeof x === "string"))].slice(0, 200) : [];
  if (branchIds.length) {
    const found = await db.select({ id: branches.id }).from(branches).where(and(inArray(branches.id, branchIds), inArray(branches.brandId, await programBrandIds(db, programId))));
    if (found.length !== branchIds.length) throw fail(400, "That branch isn't in this organization");
  }
  const period = body.period ?? "once";
  if (!(PERIODS as readonly unknown[]).includes(period)) throw fail(400, "The challenge runs once, weekly or monthly");
  const minLevel = whole(body.minLevel ?? 1, 1, 1000);
  if (minLevel === undefined) throw fail(400, "The level needed is a whole number, 1 or more");
  const xpReward = whole(body.xpReward ?? 0, 0, 1_000_000);
  if (xpReward === undefined) throw fail(400, "The XP reward is a whole number, 0 or more");
  const status = body.status ?? "draft";
  if (status !== "draft" && status !== "published" && status !== "archived") throw fail(400, "The status is draft, published or archived");
  const startsAt = when(body.startsAt);
  const endsAt = when(body.endsAt);
  if (startsAt === undefined || endsAt === undefined) throw fail(400, "Type the dates as dates");
  if (startsAt && endsAt && endsAt <= startsAt) throw fail(400, "The challenge has to end after it starts");
  const sort = whole(body.sort ?? 0, -10_000, 10_000) ?? 0;
  return { name, description, icon, steps, branchIds, period: period as Challenge["period"], minLevel, xpReward, status, startsAt, endsAt, sort };
}

export async function listChallenges(db: Db, programId: string): Promise<Challenge[]> {
  return db.select().from(loyaltyChallenges).where(eq(loyaltyChallenges.programId, programId)).orderBy(asc(loyaltyChallenges.sort), asc(loyaltyChallenges.createdAt));
}

export async function createChallenge(db: Db, programId: string, input: ChallengeInput): Promise<Challenge> {
  const [row] = await db.insert(loyaltyChallenges).values({ id: newId("loyaltyChallenge"), programId, ...input }).returning();
  return row!;
}

export async function updateChallenge(db: Db, programId: string, id: string, input: ChallengeInput): Promise<{ before: Challenge; after: Challenge }> {
  const [before] = await db.select().from(loyaltyChallenges).where(and(eq(loyaltyChallenges.id, id), eq(loyaltyChallenges.programId, programId)));
  if (!before) throw fail(404, "Challenge not found");
  const [after] = await db.update(loyaltyChallenges).set({ ...input, updatedAt: new Date() }).where(eq(loyaltyChallenges.id, id)).returning();
  return { before, after: after! };
}

/* ---------------------------------------------------------------- periods */

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
const dayFrom = (n: number) => new Date(n * 86_400_000).toISOString().slice(0, 10);

/**
 * The business days a challenge's current run covers, for a given business day: everything for
 * once-only ones, Saturday to Friday for weekly ones (the Egyptian week), the calendar month for
 * monthly ones. key names the run, so a guest completes each run once.
 */
export function periodOf(period: Challenge["period"], day: string): { key: string; from: string | null; to: string | null } {
  if (period === "once") return { key: "all", from: null, to: null };
  if (period === "month") {
    const [y, m] = day.split("-").map(Number) as [number, number];
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const from = `${day.slice(0, 7)}-01`;
    return { key: from, from, to: `${day.slice(0, 7)}-${String(last).padStart(2, "0")}` };
  }
  const n = dayNumber(day);
  const dow = new Date(n * 86_400_000).getUTCDay(); // 0 Sunday … 6 Saturday
  const start = n - ((dow + 1) % 7);
  return { key: dayFrom(start), from: dayFrom(start), to: dayFrom(start + 6) };
}

/* ---------------------------------------------------------------- progress */

/** How far the guest is on each step, counting only orders in the challenge's dates, run and branches. */
export async function stepProgress(db: Db, programId: string, customerId: string, c: Challenge, day: string): Promise<number[]> {
  const p = periodOf(c.period, day);
  const where: SQL[] = [eq(loyaltyOrders.programId, programId), eq(loyaltyOrders.customerId, customerId), isNull(loyaltyOrders.reversedAt)];
  if (p.from) where.push(gte(loyaltyOrders.day, p.from));
  if (p.to) where.push(lte(loyaltyOrders.day, p.to));
  if (c.startsAt) where.push(gte(loyaltyOrders.placedAt, c.startsAt));
  if (c.endsAt) where.push(sql`${loyaltyOrders.placedAt} < ${c.endsAt}`);
  if (c.branchIds.length) where.push(inArray(coreOrders.branchId, c.branchIds));
  const live = and(...where);
  const [o] = await db
    .select({ n: count(), spend: sql<string>`coalesce(sum(${loyaltyOrders.eligibleMinor}), 0)`, branches: countDistinct(coreOrders.branchId) })
    .from(loyaltyOrders)
    .innerJoin(coreOrders, eq(coreOrders.id, loyaltyOrders.orderId))
    .where(live);
  const needDishes = c.steps.some((s) => s.kind === "dishes");
  const [dishes] = needDishes
    ? await db
        .select({ n: countDistinct(coreOrderItems.itemId) })
        .from(loyaltyOrders)
        .innerJoin(coreOrders, eq(coreOrders.id, loyaltyOrders.orderId))
        .innerJoin(coreOrderItems, eq(coreOrderItems.orderId, loyaltyOrders.orderId))
        .where(and(live, isNotNull(coreOrderItems.itemId)))
    : [{ n: 0 }];
  const out: number[] = [];
  for (const s of c.steps) {
    let v = 0;
    if (s.kind === "orders") v = Number(o?.n ?? 0);
    else if (s.kind === "spend") v = Number(o?.spend ?? 0);
    else if (s.kind === "branches") v = Number(o?.branches ?? 0);
    else if (s.kind === "dishes") v = Number(dishes?.n ?? 0);
    else if (s.kind === "category" && s.categoryId) {
      const [q] = await db
        .select({ n: sql<string>`coalesce(sum(${coreOrderItems.quantity}), 0)` })
        .from(loyaltyOrders)
        .innerJoin(coreOrders, eq(coreOrders.id, loyaltyOrders.orderId))
        .innerJoin(coreOrderItems, eq(coreOrderItems.orderId, loyaltyOrders.orderId))
        .where(and(live, inArray(coreOrderItems.itemId, db.select({ id: placements.productId }).from(placements).where(eq(placements.categoryId, s.categoryId)))));
      v = Number(q?.n ?? 0);
    }
    out.push(Math.min(v, s.target));
  }
  return out;
}

const liveAt = (c: Challenge, at: Date) => c.status === "published" && (!c.startsAt || c.startsAt <= at) && (!c.endsAt || c.endsAt > at);

async function levelOf(db: Db, programId: string, customerId: string): Promise<number> {
  const active = await activeConfig(db, programId);
  const [m] = await db.select({ xpMilli: loyaltyMembers.xpMilli }).from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  return active ? levelFor(active.config, wholeXp(m?.xpMilli ?? 0)).level : 1;
}

/**
 * Completes every published challenge whose steps the guest has now all reached, in the run the
 * order falls in, giving its XP once. Run under the guest's lock (inside the caller's transaction),
 * after an order is processed. Returns what it completed.
 */
export async function checkChallenges(db: Db, programId: string, customerId: string, opts: { orderId?: string | null; now?: Date; actor?: Actor } = {}): Promise<Challenge[]> {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? SYSTEM;
  const active = await activeConfig(db, programId);
  if (!active?.enabled) return [];
  const [order] = opts.orderId ? await db.select({ day: loyaltyOrders.day, placedAt: loyaltyOrders.placedAt }).from(loyaltyOrders).where(eq(loyaltyOrders.orderId, opts.orderId)) : [];
  const at = order?.placedAt ?? now;
  const day = order?.day ?? businessDay(now, active.config.timezone, active.config.dayCutoffMinutes);
  const all = (await listChallenges(db, programId)).filter((c) => liveAt(c, at));
  if (!all.length) return [];
  await lockMember(db, programId, customerId);
  const level = await levelOf(db, programId, customerId);
  const done = new Set((await db.select({ id: loyaltyMemberChallenges.challengeId, period: loyaltyMemberChallenges.period }).from(loyaltyMemberChallenges).where(and(eq(loyaltyMemberChallenges.programId, programId), eq(loyaltyMemberChallenges.customerId, customerId)))).map((r) => `${r.id}:${r.period}`));
  const completed: Challenge[] = [];
  let xp = 0;
  for (const c of all) {
    if (level < c.minLevel) continue;
    const key = periodOf(c.period, day).key;
    if (done.has(`${c.id}:${key}`)) continue;
    const progress = await stepProgress(db, programId, customerId, c, day);
    if (!progress.every((v, i) => v >= c.steps[i]!.target)) continue;
    const [row] = await db
      .insert(loyaltyMemberChallenges)
      .values({ id: newId("loyaltyMemberChallenge"), programId, customerId, challengeId: c.id, period: key, xpAwarded: c.xpReward, orderId: opts.orderId ?? null, completedAt: now })
      .onConflictDoNothing()
      .returning({ id: loyaltyMemberChallenges.id });
    if (!row) continue;
    completed.push(c);
    await notify(db, programId, customerId, "challenge", `challenge:${c.id}:${key}`, { name: c.name, xp: c.xpReward, link: "/rewards", ref: c.id }, now);
    if (c.xpReward > 0) {
      xp += c.xpReward * XP_SCALE;
      await db.insert(loyaltyXpLedger).values({ id: newId("loyaltyEntry"), programId, customerId, orderId: null, kind: "bonus", xpMilli: c.xpReward * XP_SCALE, reason: `Challenge: ${c.name.en}`, actorKind: actor.kind, actorId: actor.id, createdAt: now });
    }
  }
  if (xp) await db.update(loyaltyMembers).set({ xpMilli: sql`${loyaltyMembers.xpMilli} + ${xp}`, updatedAt: now }).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  return completed;
}

/** The guest's live challenges (their level allows), with progress in the current run, and whether this run is done. */
export async function guestChallenges(db: Db, programId: string, customerId: string, now = new Date()) {
  const active = await activeConfig(db, programId);
  if (!active?.enabled) return [];
  const day = businessDay(now, active.config.timezone, active.config.dayCutoffMinutes);
  const level = await levelOf(db, programId, customerId);
  const list = (await listChallenges(db, programId)).filter((c) => liveAt(c, now) && level >= c.minLevel);
  const mine = await db.select().from(loyaltyMemberChallenges).where(and(eq(loyaltyMemberChallenges.programId, programId), eq(loyaltyMemberChallenges.customerId, customerId)));
  const sectionIds = [...new Set(list.flatMap((c) => c.steps.map((s) => s.categoryId).filter((x): x is string => !!x)))];
  const sections = new Map(
    (sectionIds.length ? await db.select({ id: categories.id, en: categories.nameEn, ar: categories.nameAr }).from(categories).where(inArray(categories.id, sectionIds)) : []).map((r) => [r.id, { en: r.en, ar: r.ar }]),
  );
  const out = [];
  for (const c of list) {
    const p = periodOf(c.period, day);
    const m = mine.find((r) => r.challengeId === c.id && r.period === p.key);
    const progress = await stepProgress(db, programId, customerId, c, day);
    out.push({
      id: c.id,
      name: c.name,
      description: c.description,
      icon: c.icon,
      period: c.period,
      steps: c.steps.map((s, i) => ({ kind: s.kind, target: s.target, categoryId: s.categoryId ?? null, category: s.categoryId ? (sections.get(s.categoryId) ?? null) : null, progress: m ? s.target : progress[i]! })),
      xpReward: c.xpReward,
      /** The last business day of this run, or of the challenge (null: no end). */
      endsOn: p.to ?? (c.endsAt ? businessDay(new Date(c.endsAt.getTime() - 1), active.config.timezone, active.config.dayCutoffMinutes) : null),
      completedAt: m?.completedAt ?? null,
      seen: m ? m.seenAt !== null : null,
    });
  }
  return out;
}

/** The app showed the celebration for these completions. */
export async function markChallengesSeen(db: Db, programId: string, customerId: string, ids: string[], now = new Date()) {
  if (!ids.length) return;
  await db
    .update(loyaltyMemberChallenges)
    .set({ seenAt: now })
    .where(and(and(eq(loyaltyMemberChallenges.programId, programId), eq(loyaltyMemberChallenges.customerId, customerId)), inArray(loyaltyMemberChallenges.challengeId, ids), isNull(loyaltyMemberChallenges.seenAt)));
}
