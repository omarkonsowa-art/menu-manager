import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { newId, type Actor, type CrumbEvent } from "@crumb/core";
import { businessDay, carriedSpend, configProblems, EMPTY_GUEST, levelFor, pendingValue, processOrder, streakOn, VALUE_SCALE, valueToMinor, wholeXp, type GuestState, type LoyaltyConfig } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { reverseRedemptionsForOrder } from "./loyalty-rewards";
import { checkAchievements } from "./loyalty-achievements";
import { checkChallenges } from "./loyalty-challenges";
import { notify } from "./loyalty-notify";
import { programForOrder } from "./loyalty-programs";
import { collectStamps, passportOf } from "./loyalty-stamps";

const { loyaltyConfigVersions, loyaltyExperiments, loyaltyMembers, loyaltyOrders, loyaltyXpLedger, loyaltyTokenLedger, loyaltyTokenLots, loyaltyRedemptions, coreOrders } = schema;

/*
 * Crumb Loyalty's database side. The rules live in @crumb/loyalty; this file keeps the ledgers.
 *
 * An order earns when it's delivered, or when its source reports it completed, and the guest is
 * known by phone through Core customers (so phone and WhatsApp orders count too). Each order is
 * recorded once in loyalty.orders (the idempotency key). The guest's state is then rebuilt by
 * replaying all their live orders in time order, each with the config version it was first
 * processed under. That makes late orders, cancellations and refunds deterministic (spec 6.8, 20).
 * Whatever the replay changes is written to the append-only ledgers as rows, and nothing is edited
 * in place. Loyalty reacts to Core and Dispatch events in recordEvents, in the caller's transaction.
 */

const SYSTEM: Actor = { kind: "system", id: "loyalty" };
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/* ---------------------------------------------------------------- configuration */

export interface ConfigVersion {
  version: number;
  enabled: boolean;
  config: LoyaltyConfig;
  note: string | null;
  createdAt: Date;
}

/** The configuration in force (the newest version), or null when the organization never set one. */
export async function activeConfig(db: Db, programId: string): Promise<ConfigVersion | null> {
  const [row] = await db
    .select()
    .from(loyaltyConfigVersions)
    .where(and(eq(loyaltyConfigVersions.programId, programId), isNull(loyaltyConfigVersions.experimentId)))
    .orderBy(desc(loyaltyConfigVersions.version))
    .limit(1);
  return row ? { version: row.version, enabled: row.enabled, config: row.config, note: row.note, createdAt: row.createdAt } : null;
}

/** Whether a guest is in an experiment's test group: a stable hash of both ids, so it never changes. */
export function inTestGroup(experimentId: string, customerId: string, shareBp: number): boolean {
  let h = 0x811c9dc5;
  for (const ch of `${experimentId}:${customerId}`) {
    h ^= ch.charCodeAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h % 10_000 < shareBp;
}

/**
 * The settings a guest earns under now: the live ones, or a running experiment's when the guest is
 * in its test group (loyalty-experiments.ts). Same shape as activeConfig.
 */
export async function configFor(db: Db, programId: string, customerId: string): Promise<ConfigVersion | null> {
  const active = await activeConfig(db, programId);
  if (!active) return null;
  const [x] = await db.select().from(loyaltyExperiments).where(and(eq(loyaltyExperiments.programId, programId), eq(loyaltyExperiments.status, "running"))).limit(1);
  if (!x?.configVersion || !inTestGroup(x.id, customerId, x.shareBp)) return active;
  const [row] = await db.select().from(loyaltyConfigVersions).where(and(eq(loyaltyConfigVersions.programId, programId), eq(loyaltyConfigVersions.version, x.configVersion)));
  return row ? { version: row.version, enabled: active.enabled, config: row.config, note: row.note, createdAt: row.createdAt } : active;
}

/** Saves a new configuration version after checking it. Earlier versions stay, for orders that used them. */
export async function saveConfig(db: Db, programId: string, input: { enabled: boolean; config: LoyaltyConfig; note?: string | null }, actor: Actor): Promise<ConfigVersion> {
  let problems: string[];
  try {
    problems = configProblems(input.config);
  } catch {
    problems = ["The loyalty settings aren't in the right shape"];
  }
  if (problems.length) throw fail(400, problems.join(". "));
  const [running] = await db.select({ id: loyaltyExperiments.id }).from(loyaltyExperiments).where(and(eq(loyaltyExperiments.programId, programId), eq(loyaltyExperiments.status, "running"))).limit(1);
  if (running) throw fail(409, "End the running experiment before changing the settings");
  const version = await nextConfigVersion(db, programId);
  const [row] = await db
    .insert(loyaltyConfigVersions)
    .values({ programId, version, enabled: input.enabled, config: input.config, note: input.note ?? null, actorKind: actor.kind, actorId: actor.id })
    .returning();
  return { version: row!.version, enabled: row!.enabled, config: row!.config, note: row!.note, createdAt: row!.createdAt };
}

/** The next version number, counting experiment versions too. */
export async function nextConfigVersion(db: Db, programId: string): Promise<number> {
  const [r] = await db.select({ v: sql<number | null>`max(${loyaltyConfigVersions.version})` }).from(loyaltyConfigVersions).where(eq(loyaltyConfigVersions.programId, programId));
  return Number(r?.v ?? 0) + 1;
}

/** Every saved version, newest first, with who saved it (spec 13: versioned and audited). */
export async function configHistory(db: Db, programId: string, limit = 50) {
  const rows = await db
    .select()
    .from(loyaltyConfigVersions)
    .where(and(eq(loyaltyConfigVersions.programId, programId), isNull(loyaltyConfigVersions.experimentId)))
    .orderBy(desc(loyaltyConfigVersions.version))
    .limit(limit);
  return rows.map((r) => ({ version: r.version, enabled: r.enabled, note: r.note, actorKind: r.actorKind, actorId: r.actorId, createdAt: r.createdAt, config: r.config }));
}

/* ---------------------------------------------------------------- members and replay */

/** Locks the guest's member row for this transaction, making it on first use. */
export async function lockMember(db: Db, programId: string, customerId: string) {
  const empty = EMPTY_GUEST();
  await db.insert(loyaltyMembers).values({ customerId, programId, accrual: empty.accrual, streak: empty.streak }).onConflictDoNothing();
  const [m] = await db.select().from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId))).for("update");
  return m!;
}

type Recorded = typeof loyaltyOrders.$inferSelect;
type LedgerBase = { programId: string; customerId: string; actorKind: Actor["kind"]; actorId: string };

/** processedAt of an order recorded in this transaction and not replayed yet. */
const NEW_MARK = 0;

/**
 * Replays the guest's live orders from scratch and writes the differences: an order's first
 * processing becomes "order"/"accrue"/"issue" rows, a reversed order gets "reverse" rows for what it
 * had, and any other order whose outcome moved (a streak changed underneath it) gets "recalc" rows.
 */
async function rebuild(db: Db, programId: string, customerId: string, now: Date, reversed: Recorded | null, actor: Actor) {
  const member = await lockMember(db, programId, customerId);
  const rows = await db
    .select({ rec: loyaltyOrders, subtotal: coreOrders.subtotal, discount: coreOrders.discount, deliveryFee: coreOrders.deliveryFee })
    .from(loyaltyOrders)
    .innerJoin(coreOrders, eq(coreOrders.id, loyaltyOrders.orderId))
    .where(and(and(eq(loyaltyOrders.programId, programId), eq(loyaltyOrders.customerId, customerId)), isNull(loyaltyOrders.reversedAt)))
    .orderBy(asc(loyaltyOrders.placedAt), asc(loyaltyOrders.orderId));
  const versions = [...new Set([...rows.map((r) => r.rec.configVersion), ...(reversed ? [reversed.configVersion] : [])])];
  const configs = new Map(
    (versions.length ? await db.select().from(loyaltyConfigVersions).where(and(eq(loyaltyConfigVersions.programId, programId), inArray(loyaltyConfigVersions.version, versions))) : []).map((v) => [v.version, v.config]),
  );
  const configOf = (version: number) => {
    const c = configs.get(version);
    if (!c) throw new Error(`Loyalty config version ${version} is missing`);
    return c;
  };

  let state: GuestState = EMPTY_GUEST();
  let tokenDelta = 0;
  const xpRows: (typeof loyaltyXpLedger.$inferInsert)[] = [];
  const tokenRows: (typeof loyaltyTokenLedger.$inferInsert)[] = [];
  const lots: (typeof loyaltyTokenLots.$inferInsert)[] = [];
  const takeBack: { orderId: string; tokens: number }[] = [];
  const base: LedgerBase = { programId, customerId, actorKind: actor.kind, actorId: actor.id };
  const entry = () => newId("loyaltyEntry");

  if (reversed) {
    const tv = configOf(reversed.configVersion).tokenValueMinor * VALUE_SCALE;
    xpRows.push({ ...base, id: entry(), orderId: reversed.orderId, kind: "reverse", xpMilli: -reversed.xpMilli, configVersion: reversed.configVersion, reason: "Order cancelled" });
    tokenRows.push({ ...base, id: entry(), orderId: reversed.orderId, kind: "reverse", value: -(reversed.accruedValue - reversed.tokensIssued * tv), tokens: -reversed.tokensIssued, configVersion: reversed.configVersion, reason: "Order cancelled" });
    tokenDelta -= reversed.tokensIssued;
    if (reversed.tokensIssued) takeBack.push({ orderId: reversed.orderId, tokens: reversed.tokensIssued });
  }

  for (const { rec, subtotal, discount, deliveryFee } of rows) {
    const config = configOf(rec.configVersion);
    const tv = config.tokenValueMinor * VALUE_SCALE;
    const out = processOrder(config, state, { placedAt: rec.placedAt, subtotal, discount, deliveryFee });
    state = out.state;
    const fresh = rec.processedAt.getTime() === NEW_MARK;
    const dXp = out.xpMilli - (fresh ? 0 : rec.xpMilli);
    const dValue = out.accruedValue - (fresh ? 0 : rec.accruedValue);
    const dTokens = out.tokensIssued - (fresh ? 0 : rec.tokensIssued);
    if (fresh) {
      xpRows.push({ ...base, id: entry(), orderId: rec.orderId, kind: "order", xpMilli: out.xpMilli, multiplierPct: out.multiplierPct, configVersion: rec.configVersion });
      tokenRows.push({ ...base, id: entry(), orderId: rec.orderId, kind: "accrue", value: out.accruedValue, configVersion: rec.configVersion });
    } else {
      if (dXp) xpRows.push({ ...base, id: entry(), orderId: rec.orderId, kind: "recalc", xpMilli: dXp, multiplierPct: out.multiplierPct, configVersion: rec.configVersion, reason: "Streak history changed" });
      if (dValue) tokenRows.push({ ...base, id: entry(), orderId: rec.orderId, kind: "recalc", value: dValue, configVersion: rec.configVersion, reason: "History changed" });
    }
    if (dTokens > 0) {
      const lotId = entry();
      lots.push({ id: lotId, programId, customerId, orderId: rec.orderId, tokens: dTokens, remaining: dTokens, issuedAt: now, expiresAt: config.tokenValidityMonths == null ? null : addMonths(now, config.tokenValidityMonths) });
      tokenRows.push({ ...base, id: entry(), orderId: rec.orderId, kind: fresh ? "issue" : "recalc", value: -dTokens * tv, tokens: dTokens, lotId, configVersion: rec.configVersion });
    } else if (dTokens < 0) {
      tokenRows.push({ ...base, id: entry(), orderId: rec.orderId, kind: "recalc", value: -dTokens * tv, tokens: dTokens, configVersion: rec.configVersion, reason: "History changed" });
      takeBack.push({ orderId: rec.orderId, tokens: -dTokens });
    }
    tokenDelta += dTokens;
    if (fresh || dXp || dValue || dTokens || out.multiplierPct !== rec.multiplierPct || out.day !== rec.day) {
      await db
        .update(loyaltyOrders)
        .set({ day: out.day, eligibleMinor: out.eligibleMinor, multiplierPct: out.multiplierPct, baseXpMilli: out.baseXpMilli, xpMilli: out.xpMilli, accruedValue: out.accruedValue, tokensIssued: out.tokensIssued, ...(fresh ? { processedAt: now } : {}) })
        .where(eq(loyaltyOrders.orderId, rec.orderId));
    }
  }

  if (xpRows.length) await db.insert(loyaltyXpLedger).values(xpRows.map((r) => ({ ...r, createdAt: now })));
  if (lots.length) await db.insert(loyaltyTokenLots).values(lots);
  if (tokenRows.length) await db.insert(loyaltyTokenLedger).values(tokenRows.map((r) => ({ ...r, createdAt: now })));
  for (const t of takeBack) await takeFromLots(db, programId, customerId, t.orderId, t.tokens);
  // XP and tokens move by what this replay wrote, so staff adjustments (outside the replay) stay.
  const xpDelta = xpRows.reduce((n, r) => n + r.xpMilli, 0);
  await db.update(loyaltyMembers).set({ xpMilli: member.xpMilli + xpDelta, accrual: state.accrual, streak: state.streak, tokens: member.tokens + tokenDelta, updatedAt: now }).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
}

/**
 * Takes tokens back out of the wallet's lots: the order's own lot first, then the newest ones. What
 * the guest already spent stays spent; the member balance goes below zero instead (spec 20).
 */
async function takeFromLots(db: Db, programId: string, customerId: string, orderId: string, tokens: number) {
  let left = tokens;
  const all = await db.select().from(loyaltyTokenLots).where(and(eq(loyaltyTokenLots.programId, programId), eq(loyaltyTokenLots.customerId, customerId))).orderBy(desc(loyaltyTokenLots.issuedAt), desc(loyaltyTokenLots.id));
  for (const lot of [...all.filter((l) => l.orderId === orderId), ...all.filter((l) => l.orderId !== orderId)]) {
    if (left <= 0) break;
    const take = Math.min(lot.remaining, left);
    if (take <= 0) continue;
    await db.update(loyaltyTokenLots).set({ remaining: lot.remaining - take }).where(eq(loyaltyTokenLots.id, lot.id));
    lot.remaining -= take;
    left -= take;
  }
}

export function addMonths(from: Date, months: number): Date {
  const at = new Date(from);
  at.setUTCMonth(at.getUTCMonth() + months);
  return at;
}

/* ---------------------------------------------------------------- orders */

/**
 * Earns an order's XP and tokens, once (spec test H). Nothing happens when the organization's
 * program is off, the order has no customer, it was cancelled, or it was already processed.
 * Returns whether this call processed it.
 */
export async function processLoyaltyOrder(db: Db, orderId: string, now = new Date(), actor: Actor = SYSTEM): Promise<boolean> {
  const [order] = await db.select().from(coreOrders).where(eq(coreOrders.id, orderId));
  if (!order?.customerId || order.commercialState === "cancelled") return false;
  const programId = await programForOrder(db, orderId);
  if (!programId) return false;
  const active = await configFor(db, programId, order.customerId);
  if (!active?.enabled) return false;
  const before = await lockMember(db, programId, order.customerId);
  const inserted = await db
    .insert(loyaltyOrders)
    .values({
      orderId,
      programId: programId,
      customerId: order.customerId,
      configVersion: active.version,
      placedAt: order.placedAt,
      day: businessDay(order.placedAt, active.config.timezone, active.config.dayCutoffMinutes),
      eligibleMinor: 0,
      multiplierPct: 100,
      baseXpMilli: 0,
      xpMilli: 0,
      accruedValue: 0,
      tokensIssued: 0,
      processedAt: new Date(NEW_MARK),
    })
    .onConflictDoNothing()
    .returning({ orderId: loyaltyOrders.orderId });
  if (!inserted.length) return false;
  await rebuild(db, programId, order.customerId, now, null, actor);
  // Challenges first: their XP can reach a level that unlocks a badge.
  await checkChallenges(db, programId, order.customerId, { orderId, now, actor });
  await checkAchievements(db, programId, order.customerId, { orderId, now, actor });
  // After badges and challenges, so their bonus points count toward the next stamp piece.
  await collectStamps(db, programId, order.customerId, { orderId, now });
  await tellAboutOrder(db, active.config, programId, order.customerId, orderId, wholeXp(before.xpMilli), now);
  return true;
}

/** Notices after an order: tokens it released, and a new level or rank (a rank says both). */
async function tellAboutOrder(db: Db, config: LoyaltyConfig, programId: string, customerId: string, orderId: string, xpBefore: number, now: Date) {
  const [[rec], [m]] = await Promise.all([
    db.select({ tokens: loyaltyOrders.tokensIssued }).from(loyaltyOrders).where(eq(loyaltyOrders.orderId, orderId)),
    db.select({ xpMilli: loyaltyMembers.xpMilli, tokens: loyaltyMembers.tokens }).from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId))),
  ]);
  if (rec && rec.tokens > 0) await notify(db, programId, customerId, "tokens", `tokens:${orderId}`, { n: rec.tokens, total: Math.max(m?.tokens ?? 0, rec.tokens), link: "/rewards", ref: orderId }, now);
  if (!m) return;
  const was = levelFor(config, xpBefore);
  const is = levelFor(config, wholeXp(m.xpMilli));
  if (is.rank.key !== was.rank.key && is.level > was.level) await notify(db, programId, customerId, "rank", `rank:${is.rank.key}`, { n: is.level, name: is.rank.name, link: "/rewards" }, now);
  else if (is.level > was.level) await notify(db, programId, customerId, "level", `level:${is.level}`, { n: is.level, link: "/rewards" }, now);
}

/** Takes back what a processed order earned when it's cancelled or refunded in full, and replays the rest. */
export async function reverseLoyaltyOrder(db: Db, orderId: string, now = new Date(), actor: Actor = SYSTEM): Promise<boolean> {
  const [rec] = await db.select().from(loyaltyOrders).where(eq(loyaltyOrders.orderId, orderId));
  if (!rec || rec.reversedAt) return false;
  await lockMember(db, rec.programId, rec.customerId);
  const [marked] = await db.update(loyaltyOrders).set({ reversedAt: now }).where(and(eq(loyaltyOrders.orderId, orderId), isNull(loyaltyOrders.reversedAt))).returning();
  if (!marked) return false;
  await rebuild(db, rec.programId, rec.customerId, now, rec, actor);
  return true;
}

/**
 * Loyalty's reaction to recorded events: a delivered order, or one its source reports completed,
 * earns; a cancelled one gives back what it earned. Other events don't touch the database.
 */
export async function onLoyaltyEvents(db: Db, events: CrumbEvent[]): Promise<void> {
  for (const e of events) {
    const after = (e.after ?? {}) as { outcome?: string; state?: string };
    const at = new Date(e.occurredAt);
    if (e.type === "DELIVERY_COMPLETED" && after.outcome === "delivered") await processLoyaltyOrder(db, e.entityId, at);
    else if ((e.type === "ORDER_CREATED" || e.type === "ORDER_UPDATED") && after.state === "completed") await processLoyaltyOrder(db, e.entityId, at);
    else if (e.type === "ORDER_CANCELLED") {
      await reverseLoyaltyOrder(db, e.entityId, at);
      // Tokens spent on a cancelled order go back to the guest.
      await reverseRedemptionsForOrder(db, e.entityId, at);
    }
  }
}

/* ---------------------------------------------------------------- reconciliation */

export interface Reconciliation {
  customerId: string;
  ok: boolean;
  ledgerXpMilli: number;
  memberXpMilli: number;
  ledgerPendingValue: number;
  memberPendingValue: number;
  ledgerTokens: number;
  memberTokens: number;
  lotTokens: number;
}

/**
 * Checks a guest's derived state against the ledgers (spec test J): XP equals the XP ledger, pending
 * reward value equals what was accrued less what was released, and the token balance equals both
 * the token ledger and the tokens left in lots.
 */
export async function reconcileMember(db: Db, programId: string, customerId: string): Promise<Reconciliation> {
  const [m] = await db.select().from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  const [xp] = await db.select({ n: sql<string>`coalesce(sum(${loyaltyXpLedger.xpMilli}), 0)` }).from(loyaltyXpLedger).where(and(eq(loyaltyXpLedger.programId, programId), eq(loyaltyXpLedger.customerId, customerId)));
  const [tk] = await db
    .select({ value: sql<string>`coalesce(sum(${loyaltyTokenLedger.value}), 0)`, tokens: sql<string>`coalesce(sum(${loyaltyTokenLedger.tokens}), 0)` })
    .from(loyaltyTokenLedger)
    .where(and(eq(loyaltyTokenLedger.programId, programId), eq(loyaltyTokenLedger.customerId, customerId)));
  const [lots] = await db.select({ n: sql<string>`coalesce(sum(${loyaltyTokenLots.remaining}), 0)` }).from(loyaltyTokenLots).where(and(eq(loyaltyTokenLots.programId, programId), eq(loyaltyTokenLots.customerId, customerId)));
  const r = {
    customerId,
    ledgerXpMilli: Number(xp!.n),
    memberXpMilli: m?.xpMilli ?? 0,
    ledgerPendingValue: Number(tk!.value),
    memberPendingValue: m ? pendingValue(m.accrual) : 0,
    ledgerTokens: Number(tk!.tokens),
    memberTokens: m?.tokens ?? 0,
    lotTokens: Number(lots!.n),
  };
  const ok = r.ledgerXpMilli === r.memberXpMilli && r.ledgerPendingValue === r.memberPendingValue && r.ledgerTokens === r.memberTokens && (r.memberTokens < 0 || r.lotTokens === r.memberTokens);
  return { ...r, ok };
}

/* ---------------------------------------------------------------- a guest's summary */

const RECENT = 30;

/**
 * Everything the guest's loyalty screen and the staff profile show (spec 11.1), from the member row,
 * lots and ledgers. Level and token progress are separate on purpose (spec 11.2). Null fields mean
 * the program isn't set up.
 */
export async function loyaltySummary(db: Db, programId: string, customerId: string, now = new Date()) {
  const active = await configFor(db, programId, customerId);
  if (!active) return { enabled: false as const };
  const config = active.config;
  const [m] = await db.select().from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  const state: GuestState = m ? { xpMilli: m.xpMilli, accrual: m.accrual, streak: m.streak } : EMPTY_GUEST();
  const xp = wholeXp(state.xpMilli);
  const level = levelFor(config, xp);
  const today = businessDay(now, config.timezone, config.dayCutoffMinutes);
  const streak = streakOn(config.streak, state.streak, today);
  const pending = pendingValue(state.accrual);
  const carried = carriedSpend(state.accrual);
  const milestone = config.issuance.mode === "milestone" ? config.issuance.milestoneMinor : null;
  const [expiring] = await db
    .select({ at: loyaltyTokenLots.expiresAt, tokens: sql<number>`sum(${loyaltyTokenLots.remaining})::int` })
    .from(loyaltyTokenLots)
    .where(and(and(eq(loyaltyTokenLots.programId, programId), eq(loyaltyTokenLots.customerId, customerId)), gt(loyaltyTokenLots.remaining, 0), isNotNull(loyaltyTokenLots.expiresAt), gt(loyaltyTokenLots.expiresAt, now)))
    .groupBy(loyaltyTokenLots.expiresAt)
    .orderBy(asc(loyaltyTokenLots.expiresAt))
    .limit(1);
  const [reserved] = await db
    .select({ n: sql<string>`coalesce(sum(${loyaltyRedemptions.tokens}), 0)` })
    .from(loyaltyRedemptions)
    .where(and(and(eq(loyaltyRedemptions.programId, programId), eq(loyaltyRedemptions.customerId, customerId)), eq(loyaltyRedemptions.state, "reserved"), gt(loyaltyRedemptions.reservedUntil, now)));
  const history = await db
    .select({ order: loyaltyOrders, ref: coreOrders.externalRef })
    .from(loyaltyOrders)
    .innerJoin(coreOrders, eq(coreOrders.id, loyaltyOrders.orderId))
    .where(and(eq(loyaltyOrders.programId, programId), eq(loyaltyOrders.customerId, customerId)))
    .orderBy(desc(loyaltyOrders.placedAt))
    .limit(RECENT);
  return {
    enabled: active.enabled,
    level: { level: level.level, maxLevel: level.maxLevel, xp, levelXp: level.levelXp, nextXp: level.nextXp, remaining: level.remaining },
    rank: { key: level.rank.key, name: level.rank.name, color: level.rank.color, next: level.nextRank ? { key: level.nextRank.key, name: level.nextRank.name, fromLevel: level.nextRank.fromLevel } : null },
    ranks: config.ranks.map((r) => ({ key: r.key, name: r.name, fromLevel: r.fromLevel, color: r.color })),
    tokens: {
      available: m?.tokens ?? 0,
      /** Held for a checkout in progress (already out of `available`). */
      reserved: Number(reserved?.n ?? 0),
      tokenValueMinor: config.tokenValueMinor,
      /** Accrued value not yet released as tokens (minor units, rounded down). */
      pendingMinor: valueToMinor(pending),
      milestoneMinor: milestone,
      /** Spending toward the next milestone, and the tokens it will release at today's rate. */
      progressMinor: milestone ? carried % milestone : null,
      nextDropTokens: milestone ? Math.floor((milestone * config.rewardRateBp) / VALUE_SCALE / config.tokenValueMinor) : null,
      expiring: expiring?.at ? { at: expiring.at, tokens: expiring.tokens } : null,
    },
    streak: { days: streak.days, today: streak.today, activePct: streak.activePct, nextPct: streak.nextPct, topPct: config.streak.ladderPct[config.streak.ladderPct.length - 1]!, longest: streak.longest, freezesLeft: streak.freezesLeft, qualifyingMinor: config.streak.qualifyingMinor },
    rewardRateBp: config.rewardRateBp,
    /** The stamp passport: the mystery stamp being filled and the stamp book. */
    passport: await passportOf(db, programId, customerId, config, m ?? null),
    history: history.map(({ order: o, ref }) => ({
      orderId: o.orderId,
      orderRef: ref,
      day: o.day,
      eligibleMinor: o.eligibleMinor,
      multiplierPct: o.multiplierPct,
      baseXp: wholeXp(o.baseXpMilli),
      xp: wholeXp(o.xpMilli),
      tokens: o.tokensIssued,
      rewardMinor: valueToMinor(o.accruedValue),
      reversed: !!o.reversedAt,
    })),
  };
}
