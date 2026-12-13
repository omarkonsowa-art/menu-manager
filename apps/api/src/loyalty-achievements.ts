import { and, asc, count, countDistinct, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { newId, type Actor } from "@crumb/core";
import { levelFor, wholeXp, XP_SCALE } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { activeConfig, lockMember } from "./loyalty";
import { notify } from "./loyalty-notify";

const { coreOrders, coreOrderItems, loyaltyAchievements, loyaltyMemberAchievements, loyaltyMembers, loyaltyOrders, loyaltyRedemptions, loyaltyXpLedger } = schema;

/*
 * Crumb Loyalty achievements (spec 9): goals a guest reaches by ordering, keeping a streak, levelling
 * up, trying dishes or branches, or spending tokens. Each unlocks once and may give XP, never tokens
 * (non-purchase XP is not money, spec 4.3). Unlocks are checked after every change that can move a
 * guest's numbers, under the guest's loyalty lock, and kept even if a later refund takes the guest
 * back under the goal (spec 20: earned recognition isn't silently removed).
 */

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const SYSTEM: Actor = { kind: "system", id: "loyalty" };

export type Achievement = typeof loyaltyAchievements.$inferSelect;
export type AchievementRule = Achievement["rule"];
export const RULE_KINDS = ["orders", "spend", "streak", "level", "redemptions", "branches", "dishes"] as const;

export interface AchievementInput {
  name: { en: string; ar: string };
  description: { en: string; ar: string };
  icon: string;
  rule: AchievementRule;
  xpReward: number;
  secret: boolean;
  status: "draft" | "published" | "archived";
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

/** Reads an achievement from a request body, or says what's wrong (400). */
export function achievementInput(body: Record<string, unknown>): AchievementInput {
  const n = (body.name ?? {}) as Record<string, unknown>;
  const d = (body.description ?? {}) as Record<string, unknown>;
  const name = { en: text(n.en, 60), ar: text(n.ar, 60) };
  if (!name.en || !name.ar) throw fail(400, "Give the achievement a name in English and Arabic");
  const description = { en: text(d.en, 300), ar: text(d.ar, 300) };
  const icon = text(body.icon, 16) || "star";
  const r = (body.rule ?? {}) as Record<string, unknown>;
  if (!(RULE_KINDS as readonly string[]).includes(r.kind as string)) throw fail(400, "Pick what the achievement counts");
  const target = whole(r.target, 1, 100_000_000);
  if (target === undefined) throw fail(400, "The goal is a whole number, 1 or more");
  const xpReward = whole(body.xpReward ?? 0, 0, 1_000_000);
  if (xpReward === undefined) throw fail(400, "The XP reward is a whole number, 0 or more");
  const status = body.status ?? "draft";
  if (status !== "draft" && status !== "published" && status !== "archived") throw fail(400, "The status is draft, published or archived");
  const startsAt = when(body.startsAt);
  const endsAt = when(body.endsAt);
  if (startsAt === undefined || endsAt === undefined) throw fail(400, "Type the dates as dates");
  if (startsAt && endsAt && endsAt <= startsAt) throw fail(400, "The achievement has to end after it starts");
  const sort = whole(body.sort ?? 0, -10_000, 10_000) ?? 0;
  return { name, description, icon, rule: { kind: r.kind as AchievementRule["kind"], target }, xpReward, secret: body.secret === true, status, startsAt, endsAt, sort };
}

export async function listAchievements(db: Db, programId: string): Promise<Achievement[]> {
  return db.select().from(loyaltyAchievements).where(eq(loyaltyAchievements.programId, programId)).orderBy(asc(loyaltyAchievements.sort), asc(loyaltyAchievements.createdAt));
}

export async function createAchievement(db: Db, programId: string, input: AchievementInput): Promise<Achievement> {
  const [row] = await db.insert(loyaltyAchievements).values({ id: newId("loyaltyAchievement"), programId, ...input }).returning();
  return row!;
}

export async function updateAchievement(db: Db, programId: string, id: string, input: AchievementInput): Promise<{ before: Achievement; after: Achievement }> {
  const [before] = await db.select().from(loyaltyAchievements).where(and(eq(loyaltyAchievements.id, id), eq(loyaltyAchievements.programId, programId)));
  if (!before) throw fail(404, "Achievement not found");
  const [after] = await db.update(loyaltyAchievements).set({ ...input, updatedAt: new Date() }).where(eq(loyaltyAchievements.id, id)).returning();
  return { before, after: after! };
}

/** A suggested starter set (spec 9 examples), added as drafts for the owner to review and publish. */
export const STARTER_ACHIEVEMENTS: Omit<AchievementInput, "status" | "startsAt" | "endsAt" | "secret">[] = [
  { name: { en: "First order", ar: "أول طلب" }, description: { en: "Your first order with us.", ar: "أول طلب ليك معانا." }, icon: "🎉", rule: { kind: "orders", target: 1 }, xpReward: 50, sort: 10 },
  { name: { en: "Regular face", ar: "وش مألوف" }, description: { en: "Ten orders.", ar: "عشر طلبات." }, icon: "🙌", rule: { kind: "orders", target: 10 }, xpReward: 150, sort: 20 },
  { name: { en: "One hundred orders", ar: "مية طلب" }, description: { en: "A hundred orders. Legendary.", ar: "مية طلب. أسطوري." }, icon: "💯", rule: { kind: "orders", target: 100 }, xpReward: 1000, sort: 30 },
  { name: { en: "First week", ar: "أول أسبوع" }, description: { en: "Seven days in a row.", ar: "سبع أيام ورا بعض." }, icon: "🔥", rule: { kind: "streak", target: 7 }, xpReward: 300, sort: 40 },
  { name: { en: "Thirty-day streak", ar: "سلسلة ثلاثين يوم" }, description: { en: "Thirty days in a row.", ar: "ثلاثين يوم ورا بعض." }, icon: "🌟", rule: { kind: "streak", target: 30 }, xpReward: 1500, sort: 50 },
  { name: { en: "Menu explorer", ar: "مستكشف المنيو" }, description: { en: "Ten different dishes tried.", ar: "جربت عشر أصناف مختلفة." }, icon: "🧭", rule: { kind: "dishes", target: 10 }, xpReward: 200, sort: 60 },
  { name: { en: "Branch hopper", ar: "لفّيت الفروع" }, description: { en: "Ordered from five branches.", ar: "طلبت من خمس فروع." }, icon: "📍", rule: { kind: "branches", target: 5 }, xpReward: 300, sort: 70 },
  { name: { en: "First reward", ar: "أول مكافأة" }, description: { en: "Spent tokens on your first reward.", ar: "صرفت توكنز على أول مكافأة." }, icon: "🎁", rule: { kind: "redemptions", target: 1 }, xpReward: 50, sort: 80 },
  { name: { en: "Level 10", ar: "المستوى 10" }, description: { en: "Reached level 10.", ar: "وصلت للمستوى 10." }, icon: "⭐", rule: { kind: "level", target: 10 }, xpReward: 0, sort: 90 },
  { name: { en: "Level 25", ar: "المستوى 25" }, description: { en: "Reached level 25.", ar: "وصلت للمستوى 25." }, icon: "🏅", rule: { kind: "level", target: 25 }, xpReward: 0, sort: 100 },
  { name: { en: "Level 50", ar: "المستوى 50" }, description: { en: "The top level.", ar: "أعلى مستوى." }, icon: "👑", rule: { kind: "level", target: 50 }, xpReward: 0, sort: 110 },
  { name: { en: "Big spender", ar: "زبون تقيل" }, description: { en: "EGP 10,000 of orders.", ar: "طلبات بـ 10,000 ج.م." }, icon: "💎", rule: { kind: "spend", target: 1_000_000 }, xpReward: 500, sort: 120 },
];

/** Adds the starter set as drafts; skips ones whose rule the program already has. */
export async function addStarterAchievements(db: Db, programId: string): Promise<Achievement[]> {
  const have = new Set((await listAchievements(db, programId)).map((a) => `${a.rule.kind}:${a.rule.target}`));
  const added: Achievement[] = [];
  for (const s of STARTER_ACHIEVEMENTS) {
    if (have.has(`${s.rule.kind}:${s.rule.target}`)) continue;
    added.push(await createAchievement(db, programId, { ...s, secret: false, status: "draft", startsAt: null, endsAt: null }));
  }
  return added;
}

/* ---------------------------------------------------------------- progress */

export type Stats = Record<AchievementRule["kind"], number>;

/** The numbers achievements count, from the guest's processed orders (not reversed), member row and redemptions. */
export async function statsOf(db: Db, programId: string, customerId: string): Promise<Stats> {
  const live = and(and(eq(loyaltyOrders.programId, programId), eq(loyaltyOrders.customerId, customerId)), isNull(loyaltyOrders.reversedAt));
  const [orders] = await db
    .select({ n: count(), spend: sql<string>`coalesce(sum(${loyaltyOrders.eligibleMinor}), 0)`, branches: countDistinct(coreOrders.branchId) })
    .from(loyaltyOrders)
    .innerJoin(coreOrders, eq(coreOrders.id, loyaltyOrders.orderId))
    .where(live);
  const [dishes] = await db
    .select({ n: countDistinct(coreOrderItems.itemId) })
    .from(loyaltyOrders)
    .innerJoin(coreOrderItems, eq(coreOrderItems.orderId, loyaltyOrders.orderId))
    .where(and(live, isNotNull(coreOrderItems.itemId)));
  const [redeemed] = await db
    .select({ n: count() })
    .from(loyaltyRedemptions)
    .where(and(and(eq(loyaltyRedemptions.programId, programId), eq(loyaltyRedemptions.customerId, customerId)), inArray(loyaltyRedemptions.state, ["confirmed", "fulfilled"])));
  const [m] = await db.select().from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  const active = await activeConfig(db, programId);
  const level = active ? levelFor(active.config, wholeXp(m?.xpMilli ?? 0)).level : 1;
  return {
    orders: Number(orders?.n ?? 0),
    spend: Number(orders?.spend ?? 0),
    branches: Number(orders?.branches ?? 0),
    dishes: Number(dishes?.n ?? 0),
    redemptions: Number(redeemed?.n ?? 0),
    streak: m?.streak.longest ?? 0,
    level,
  };
}

const liveNow = (a: Achievement, now: Date) => a.status === "published" && (!a.startsAt || a.startsAt <= now) && (!a.endsAt || a.endsAt > now);

/**
 * Unlocks every published achievement the guest has now reached, giving its XP. Run under the
 * guest's lock (inside the caller's transaction). XP from one unlock can reach a level that
 * unlocks another, so it checks again until nothing new unlocks. Returns what it unlocked.
 */
export async function checkAchievements(db: Db, programId: string, customerId: string, opts: { orderId?: string | null; now?: Date; actor?: Actor } = {}): Promise<Achievement[]> {
  const now = opts.now ?? new Date();
  const actor = opts.actor ?? SYSTEM;
  const active = await activeConfig(db, programId);
  if (!active?.enabled) return [];
  const all = (await listAchievements(db, programId)).filter((a) => liveNow(a, now));
  if (!all.length) return [];
  await lockMember(db, programId, customerId);
  const unlocked: Achievement[] = [];
  for (let round = 0; round < 5; round++) {
    const have = new Set((await db.select({ id: loyaltyMemberAchievements.achievementId }).from(loyaltyMemberAchievements).where(and(eq(loyaltyMemberAchievements.programId, programId), eq(loyaltyMemberAchievements.customerId, customerId)))).map((r) => r.id));
    const stats = await statsOf(db, programId, customerId);
    const reached = all.filter((a) => !have.has(a.id) && stats[a.rule.kind] >= a.rule.target);
    if (!reached.length) break;
    let xp = 0;
    for (const a of reached) {
      const [row] = await db
        .insert(loyaltyMemberAchievements)
        .values({ id: newId("loyaltyMemberAchievement"), programId, customerId, achievementId: a.id, xpAwarded: a.xpReward, orderId: opts.orderId ?? null, unlockedAt: now })
        .onConflictDoNothing()
        .returning({ id: loyaltyMemberAchievements.id });
      if (!row) continue;
      unlocked.push(a);
      await notify(db, programId, customerId, "badge", `badge:${a.id}`, { name: a.name, description: a.description, xp: a.xpReward, link: "/rewards", ref: a.id }, now);
      if (a.xpReward > 0) {
        xp += a.xpReward * XP_SCALE;
        await db.insert(loyaltyXpLedger).values({ id: newId("loyaltyEntry"), programId, customerId, orderId: null, kind: "bonus", xpMilli: a.xpReward * XP_SCALE, reason: `Achievement: ${a.name.en}`, actorKind: actor.kind, actorId: actor.id, createdAt: now });
      }
    }
    if (!xp) break;
    await db.update(loyaltyMembers).set({ xpMilli: sql`${loyaltyMembers.xpMilli} + ${xp}`, updatedAt: now }).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  }
  return unlocked;
}

/** The guest's achievements: unlocked ones with when, and the rest with progress (secret ones hidden until unlocked). */
export async function guestAchievements(db: Db, programId: string, customerId: string, now = new Date()) {
  const all = await listAchievements(db, programId);
  const mine = await db.select().from(loyaltyMemberAchievements).where(and(eq(loyaltyMemberAchievements.programId, programId), eq(loyaltyMemberAchievements.customerId, customerId)));
  const got = new Map(mine.map((m) => [m.achievementId, m]));
  const stats = await statsOf(db, programId, customerId);
  return all
    .filter((a) => got.has(a.id) || (liveNow(a, now) && !a.secret))
    .map((a) => {
      const m = got.get(a.id);
      return {
        id: a.id,
        name: a.name,
        description: a.description,
        icon: a.icon,
        kind: a.rule.kind,
        target: a.rule.target,
        progress: Math.min(stats[a.rule.kind], a.rule.target),
        xpReward: a.xpReward,
        endsAt: a.endsAt,
        unlockedAt: m?.unlockedAt ?? null,
        seen: m ? m.seenAt !== null : null,
      };
    });
}

/** The app showed the celebration for these unlocks. */
export async function markAchievementsSeen(db: Db, programId: string, customerId: string, ids: string[], now = new Date()) {
  if (!ids.length) return;
  await db
    .update(loyaltyMemberAchievements)
    .set({ seenAt: now })
    .where(and(and(eq(loyaltyMemberAchievements.programId, programId), eq(loyaltyMemberAchievements.customerId, customerId)), inArray(loyaltyMemberAchievements.achievementId, ids), isNull(loyaltyMemberAchievements.seenAt)));
}
