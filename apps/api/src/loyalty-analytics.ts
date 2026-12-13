import { and, count, countDistinct, desc, eq, gt, gte, inArray, isNull, lt, ne, sql, sum } from "drizzle-orm";
import { businessDay, levelFor, wholeXp } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { activeConfig } from "./loyalty";

const { coreOrders, loyaltyMembers, loyaltyOrders, loyaltyXpLedger, loyaltyTokenLedger, loyaltyRedemptions, loyaltyMemberAchievements, loyaltyMemberChallenges } = schema;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

export const ANALYTICS_PERIODS = [7, 30, 90, 365] as const;

/**
 * Loyalty analytics for owners (spec Phase 5): how many guests the program reaches and keeps, what
 * it gives out and what comes back as redemptions, and the liability still in wallets. Read from the
 * ledgers, so it matches the guests' own balances. Money in minor units, tokens whole.
 */
export async function loyaltyAnalytics(db: Db, organizationId: string, days: number, now = new Date()) {
  if (!(ANALYTICS_PERIODS as readonly number[]).includes(days)) throw fail(400, `Pick a period of ${ANALYTICS_PERIODS.join(", ")} days`);
  const from = new Date(now.getTime() - days * 86_400_000);
  const active = await activeConfig(db, organizationId);
  const tokenValue = active?.config.tokenValueMinor ?? 100;
  const inPeriod = (col: Parameters<typeof gte>[0]) => and(gte(col, from), lt(col, now));

  // Orders: loyalty orders (not reversed) next to every order with a guest on it, and all orders.
  const lo = and(eq(loyaltyOrders.organizationId, organizationId), isNull(loyaltyOrders.reversedAt), inPeriod(loyaltyOrders.placedAt));
  const [orders] = await db
    .select({ n: count(), guests: countDistinct(loyaltyOrders.customerId), eligible: sum(loyaltyOrders.eligibleMinor), pct: sql<string>`avg(${loyaltyOrders.multiplierPct})`, boosted: sql<string>`count(*) filter (where ${loyaltyOrders.multiplierPct} > 100)` })
    .from(loyaltyOrders)
    .where(lo);
  const perGuest = db.select({ c: loyaltyOrders.customerId, n: count().as("n") }).from(loyaltyOrders).where(lo).groupBy(loyaltyOrders.customerId).as("per_guest");
  const [repeat] = await db.select({ n: count() }).from(perGuest).where(gt(perGuest.n, 1));
  const [all] = await db
    .select({ n: count(), withGuest: sql<string>`count(*) filter (where ${coreOrders.customerId} is not null)` })
    .from(coreOrders)
    .where(and(eq(coreOrders.organizationId, organizationId), ne(coreOrders.commercialState, "cancelled"), inPeriod(coreOrders.placedAt)));

  // Members.
  const members = await db.select({ xpMilli: loyaltyMembers.xpMilli, tokens: loyaltyMembers.tokens, joinedAt: loyaltyMembers.joinedAt, streak: loyaltyMembers.streak }).from(loyaltyMembers).where(eq(loyaltyMembers.organizationId, organizationId));
  const today = active ? businessDay(now, active.config.timezone, active.config.dayCutoffMinutes) : now.toISOString().slice(0, 10);
  const yesterday = new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const ranks = new Map((active?.config.ranks ?? []).map((r) => [r.key, 0]));
  let outstanding = 0;
  let onStreak = 0;
  let joined = 0;
  for (const m of members) {
    if (m.tokens > 0) outstanding += m.tokens;
    if (m.joinedAt >= from && m.joinedAt < now) joined++;
    if (m.streak.days >= 2 && m.streak.lastDay && m.streak.lastDay >= yesterday) onStreak++;
    if (active) {
      const key = levelFor(active.config, wholeXp(m.xpMilli)).rank.key;
      ranks.set(key, (ranks.get(key) ?? 0) + 1);
    }
  }

  // XP and tokens from the ledgers.
  const xpRows = await db
    .select({ kind: loyaltyXpLedger.kind, xp: sum(loyaltyXpLedger.xpMilli) })
    .from(loyaltyXpLedger)
    .where(and(eq(loyaltyXpLedger.organizationId, organizationId), inPeriod(loyaltyXpLedger.createdAt)))
    .groupBy(loyaltyXpLedger.kind);
  const xpOf = (kinds: string[]) => wholeXp(xpRows.filter((r) => kinds.includes(r.kind)).reduce((n, r) => n + Number(r.xp ?? 0), 0));
  const tokenRows = await db
    .select({ kind: loyaltyTokenLedger.kind, tokens: sum(loyaltyTokenLedger.tokens) })
    .from(loyaltyTokenLedger)
    .where(and(eq(loyaltyTokenLedger.organizationId, organizationId), inPeriod(loyaltyTokenLedger.createdAt)))
    .groupBy(loyaltyTokenLedger.kind);
  const tokensOf = (kinds: string[]) => tokenRows.filter((r) => kinds.includes(r.kind)).reduce((n, r) => n + Number(r.tokens ?? 0), 0);

  // Redemptions that went through (confirmed or handed over) in the period.
  const used = and(eq(loyaltyRedemptions.organizationId, organizationId), inArray(loyaltyRedemptions.state, ["confirmed", "fulfilled"]), inPeriod(loyaltyRedemptions.confirmedAt));
  const [redeemed] = await db
    .select({ n: count(), tokens: sum(loyaltyRedemptions.tokens), guests: countDistinct(loyaltyRedemptions.customerId), value: sql<string>`sum((${loyaltyRedemptions.reward}->>'valueMinor')::bigint)`, cost: sql<string>`sum((${loyaltyRedemptions.reward}->>'costMinor')::bigint)` })
    .from(loyaltyRedemptions)
    .where(used);
  const top = await db
    .select({ rewardId: loyaltyRedemptions.rewardId, name: sql<{ en: string; ar: string }>`(array_agg(${loyaltyRedemptions.reward}->'name'))[1]`, n: count(), tokens: sum(loyaltyRedemptions.tokens) })
    .from(loyaltyRedemptions)
    .where(used)
    .groupBy(loyaltyRedemptions.rewardId)
    .orderBy(desc(count()))
    .limit(5);

  const [badges] = await db.select({ n: count() }).from(loyaltyMemberAchievements).where(and(eq(loyaltyMemberAchievements.organizationId, organizationId), inPeriod(loyaltyMemberAchievements.unlockedAt)));
  const [challenges] = await db.select({ n: count() }).from(loyaltyMemberChallenges).where(and(eq(loyaltyMemberChallenges.organizationId, organizationId), inPeriod(loyaltyMemberChallenges.completedAt)));

  const issued = tokensOf(["issue", "recalc", "reverse"]);
  const spent = Number(redeemed?.tokens ?? 0);
  const ordersN = Number(orders?.n ?? 0);
  const guestsN = Number(orders?.guests ?? 0);
  return {
    from: from.toISOString(),
    to: now.toISOString(),
    days,
    enabled: active?.enabled ?? false,
    guests: {
      members: members.length,
      joined,
      active: guestsN,
      repeat: Number(repeat?.n ?? 0),
      onStreak,
      ranks: (active?.config.ranks ?? []).map((r) => ({ key: r.key, name: r.name, color: r.color, guests: ranks.get(r.key) ?? 0 })),
    },
    orders: {
      loyalty: ordersN,
      all: Number(all?.n ?? 0),
      withGuest: Number(all?.withGuest ?? 0),
      eligibleMinor: Number(orders?.eligible ?? 0),
      avgMultiplierPct: ordersN ? Math.round(Number(orders?.pct ?? 100)) : 100,
      boosted: Number(orders?.boosted ?? 0),
    },
    xp: { orders: xpOf(["order", "recalc", "reverse"]), bonus: xpOf(["bonus"]), adjusted: xpOf(["adjust"]) },
    tokens: {
      issued,
      adjusted: tokensOf(["adjust", "promo"]),
      spent,
      expired: -tokensOf(["expire"]),
      /** In wallets now (positive balances), and what they're worth. */
      outstanding,
      outstandingMinor: outstanding * tokenValue,
      tokenValueMinor: tokenValue,
    },
    redemptions: {
      count: Number(redeemed?.n ?? 0),
      guests: Number(redeemed?.guests ?? 0),
      valueMinor: Number(redeemed?.value ?? 0),
      costMinor: Number(redeemed?.cost ?? 0),
      top: top.map((t) => ({ rewardId: t.rewardId, name: t.name, count: Number(t.n), tokens: Number(t.tokens ?? 0) })),
    },
    badges: Number(badges?.n ?? 0),
    challenges: Number(challenges?.n ?? 0),
  };
}
