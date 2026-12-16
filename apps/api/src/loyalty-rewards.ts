import { and, asc, count, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { newId, type Actor } from "@crumb/core";
import { levelFor, wholeXp, XP_SCALE } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { activeConfig, addMonths, lockMember } from "./loyalty";
import { checkAchievements } from "./loyalty-achievements";
import { collectStamps } from "./loyalty-stamps";

const { loyaltyMembers, loyaltyRewards, loyaltyRedemptions, loyaltyTokenLedger, loyaltyTokenLots, loyaltyXpLedger } = schema;

/*
 * Crumb Loyalty's marketplace and wallet (spec 5.6, 10, 13.3): rewards that tokens buy, redemptions
 * that reserve tokens earliest-expiring first and are then confirmed or given back, token expiry,
 * and staff adjustments with a reason code. Every change is a ledger row; the member row moves by
 * the same amount, so reconcileMember (test J) still holds. Spending never touches XP, levels,
 * ranks or streaks (test I).
 */

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const SYSTEM: Actor = { kind: "system", id: "loyalty" };

/** How long tokens stay held for a checkout before they go back to the wallet. */
export const RESERVE_MINUTES = 15;

export type Localized = { en: string; ar: string };
export type Reward = typeof loyaltyRewards.$inferSelect;
export type Redemption = typeof loyaltyRedemptions.$inferSelect;

/* ---------------------------------------------------------------- the catalog */

export interface RewardInput {
  kind: "discount" | "product" | "other";
  name: Localized;
  description: Localized;
  tokens: number;
  valueMinor: number;
  costMinor: number;
  productId: string | null;
  minOrderMinor: number;
  minLevel: number;
  perGuestLimit: number | null;
  stock: number | null;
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

/** Reads a reward from a request body, or says what's wrong (400). */
export function rewardInput(body: Record<string, unknown>): RewardInput {
  const kind = body.kind;
  if (kind !== "discount" && kind !== "product" && kind !== "other") throw fail(400, "Pick what the reward is: a discount, a product or something else");
  const n = (body.name ?? {}) as Record<string, unknown>;
  const d = (body.description ?? {}) as Record<string, unknown>;
  const name = { en: text(n.en, 80), ar: text(n.ar, 80) };
  if (!name.en || !name.ar) throw fail(400, "Give the reward a name in English and Arabic");
  const description = { en: text(d.en, 400), ar: text(d.ar, 400) };
  const tokens = whole(body.tokens, 1, 1_000_000);
  if (tokens === undefined) throw fail(400, "The price is a whole number of tokens, 1 or more");
  const valueMinor = whole(body.valueMinor, 0, 100_000_000);
  if (valueMinor === undefined || (kind === "discount" && valueMinor < 1)) throw fail(400, "Type what the reward is worth");
  const costMinor = whole(body.costMinor ?? 0, 0, 100_000_000);
  if (costMinor === undefined) throw fail(400, "The cost can't be negative");
  const productId = typeof body.productId === "string" && body.productId ? body.productId : null;
  const minOrderMinor = whole(body.minOrderMinor ?? 0, 0, 100_000_000);
  if (minOrderMinor === undefined) throw fail(400, "The smallest order can't be negative");
  const minLevel = whole(body.minLevel ?? 1, 1, 500);
  if (minLevel === undefined) throw fail(400, "The level needed is a whole number, 1 or more");
  const perGuestLimit = body.perGuestLimit == null ? null : whole(body.perGuestLimit, 1, 10_000);
  if (perGuestLimit === undefined) throw fail(400, "The limit per guest is a whole number, 1 or more, or empty for none");
  const stock = body.stock == null ? null : whole(body.stock, 0, 10_000_000);
  if (stock === undefined) throw fail(400, "How many are left is a whole number, or empty for no limit");
  const status = body.status ?? "draft";
  if (status !== "draft" && status !== "published" && status !== "archived") throw fail(400, "The status is draft, published or archived");
  const startsAt = when(body.startsAt);
  const endsAt = when(body.endsAt);
  if (startsAt === undefined || endsAt === undefined) throw fail(400, "Type the dates as dates");
  if (startsAt && endsAt && endsAt <= startsAt) throw fail(400, "The reward has to end after it starts");
  const sort = whole(body.sort ?? 0, -10_000, 10_000) ?? 0;
  return { kind, name, description, tokens, valueMinor, costMinor, productId, minOrderMinor, minLevel, perGuestLimit, stock, status, startsAt, endsAt, sort };
}

export async function listRewards(db: Db, programId: string): Promise<Reward[]> {
  return db.select().from(loyaltyRewards).where(eq(loyaltyRewards.programId, programId)).orderBy(asc(loyaltyRewards.sort), asc(loyaltyRewards.tokens), asc(loyaltyRewards.createdAt));
}

export async function createReward(db: Db, programId: string, input: RewardInput): Promise<Reward> {
  const [row] = await db.insert(loyaltyRewards).values({ id: newId("loyaltyReward"), programId, ...input }).returning();
  return row!;
}

export async function updateReward(db: Db, programId: string, id: string, input: RewardInput): Promise<{ before: Reward; after: Reward }> {
  const [before] = await db.select().from(loyaltyRewards).where(and(eq(loyaltyRewards.id, id), eq(loyaltyRewards.programId, programId)));
  if (!before) throw fail(404, "Reward not found");
  const [after] = await db.update(loyaltyRewards).set({ ...input, updatedAt: new Date() }).where(eq(loyaltyRewards.id, id)).returning();
  return { before, after: after! };
}

const live = (r: Reward, now: Date) => r.status === "published" && (!r.startsAt || r.startsAt <= now) && (!r.endsAt || r.endsAt > now) && (r.stock === null || r.stock > 0);

/** The marketplace as a guest sees it: live rewards, and for each whether they can take it now and why not. */
export async function guestRewards(db: Db, programId: string, customerId: string, now = new Date()) {
  const active = await activeConfig(db, programId);
  if (!active?.enabled) return { enabled: false as const };
  const [m] = await db.select().from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  const level = levelFor(active.config, wholeXp(m?.xpMilli ?? 0)).level;
  const tokens = m?.tokens ?? 0;
  const rewards = (await listRewards(db, programId)).filter((r) => live(r, now));
  const used = await usedCounts(db, programId, customerId, rewards.map((r) => r.id));
  return {
    enabled: true as const,
    tokens,
    level,
    rewards: rewards.map((r) => {
      const limitReached = r.perGuestLimit !== null && (used.get(r.id) ?? 0) >= r.perGuestLimit;
      const blocked = limitReached ? "limit" : level < r.minLevel ? "level" : tokens < r.tokens ? "tokens" : null;
      return { id: r.id, kind: r.kind, name: r.name, description: r.description, tokens: r.tokens, valueMinor: r.valueMinor, minOrderMinor: r.minOrderMinor, minLevel: r.minLevel, endsAt: r.endsAt, left: r.stock, blocked, short: Math.max(0, r.tokens - tokens) };
    }),
  };
}

async function usedCounts(db: Db, programId: string, customerId: string, rewardIds: string[]) {
  if (!rewardIds.length) return new Map<string, number>();
  const rows = await db
    .select({ rewardId: loyaltyRedemptions.rewardId, n: count() })
    .from(loyaltyRedemptions)
    .where(and(and(eq(loyaltyRedemptions.programId, programId), eq(loyaltyRedemptions.customerId, customerId)), inArray(loyaltyRedemptions.rewardId, rewardIds), inArray(loyaltyRedemptions.state, ["reserved", "confirmed", "fulfilled"])))
    .groupBy(loyaltyRedemptions.rewardId);
  return new Map(rows.map((r) => [r.rewardId!, Number(r.n)]));
}

/* ---------------------------------------------------------------- the wallet */

type LedgerRow = typeof loyaltyTokenLedger.$inferInsert;
const ledger = (programId: string, customerId: string, actor: Actor, row: Omit<LedgerRow, "id" | "programId" | "customerId" | "actorKind" | "actorId">): LedgerRow => ({
  id: newId("loyaltyEntry"),
  programId,
  customerId,
  actorKind: actor.kind,
  actorId: actor.id,
  ...row,
});

/**
 * Takes `tokens` out of the guest's unexpired lots, earliest-expiring first (spec 5.6), and returns
 * where they came from. Throws 409 when the lots don't hold enough.
 */
async function takeEarliestExpiring(db: Db, programId: string, customerId: string, tokens: number, now: Date) {
  const lots = await db
    .select()
    .from(loyaltyTokenLots)
    .where(and(and(eq(loyaltyTokenLots.programId, programId), eq(loyaltyTokenLots.customerId, customerId)), gt(loyaltyTokenLots.remaining, 0), or(isNull(loyaltyTokenLots.expiresAt), gt(loyaltyTokenLots.expiresAt, now))))
    .orderBy(sql`${loyaltyTokenLots.expiresAt} asc nulls last`, asc(loyaltyTokenLots.issuedAt), asc(loyaltyTokenLots.id));
  const taken: { lotId: string; tokens: number }[] = [];
  let left = tokens;
  for (const lot of lots) {
    if (left <= 0) break;
    const take = Math.min(lot.remaining, left);
    taken.push({ lotId: lot.id, tokens: take });
    left -= take;
  }
  if (left > 0) throw fail(409, "Not enough tokens");
  for (const t of taken) await db.update(loyaltyTokenLots).set({ remaining: sql`${loyaltyTokenLots.remaining} - ${t.tokens}` }).where(eq(loyaltyTokenLots.id, t.lotId));
  return taken;
}

async function putBack(db: Db, lots: { lotId: string; tokens: number }[]) {
  for (const t of lots) await db.update(loyaltyTokenLots).set({ remaining: sql`${loyaltyTokenLots.remaining} + ${t.tokens}` }).where(eq(loyaltyTokenLots.id, t.lotId));
}

/**
 * Expires the guest's lots that are past their date (spec 5.6): an "expire" row per lot and the
 * balance down by what was left. Expiry never touches XP, levels or ranks. Call with the member locked.
 */
async function expireDueLots(db: Db, programId: string, customerId: string, now: Date, actor: Actor = SYSTEM) {
  const due = await db
    .select()
    .from(loyaltyTokenLots)
    .where(and(and(eq(loyaltyTokenLots.programId, programId), eq(loyaltyTokenLots.customerId, customerId)), gt(loyaltyTokenLots.remaining, 0), lte(loyaltyTokenLots.expiresAt, now)));
  if (!due.length) return 0;
  let total = 0;
  for (const lot of due) {
    await db.update(loyaltyTokenLots).set({ remaining: 0 }).where(eq(loyaltyTokenLots.id, lot.id));
    await db.insert(loyaltyTokenLedger).values(ledger(programId, customerId, actor, { kind: "expire", tokens: -lot.remaining, lotId: lot.id, reason: "Tokens expired", createdAt: now }));
    total += lot.remaining;
  }
  await db.update(loyaltyMembers).set({ tokens: sql`${loyaltyMembers.tokens} - ${total}`, updatedAt: now }).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  return total;
}

/** Gives back the guest's reservations whose checkout window has passed. Call with the member locked. */
async function releaseStale(db: Db, programId: string, customerId: string, now: Date) {
  const stale = await db.select().from(loyaltyRedemptions).where(and(and(eq(loyaltyRedemptions.programId, programId), eq(loyaltyRedemptions.customerId, customerId)), eq(loyaltyRedemptions.state, "reserved"), lte(loyaltyRedemptions.reservedUntil, now)));
  for (const r of stale) await giveBack(db, r, "expired", now, SYSTEM, "Checkout didn't finish in time");
}

/** Brings the guest's wallet up to date: stale reservations back, expired lots out. */
export async function settleWallet(db: Db, programId: string, customerId: string, now = new Date()) {
  await lockMember(db, programId, customerId);
  await releaseStale(db, programId, customerId, now);
  await expireDueLots(db, programId, customerId, now);
}

/** Puts a reserved (or confirmed, then reversed) redemption's tokens back where they came from. */
async function giveBack(db: Db, r: Redemption, state: "cancelled" | "expired" | "reversed", now: Date, actor: Actor, reason: string) {
  const from = state === "reversed" ? ["confirmed", "fulfilled"] : ["reserved"];
  const [moved] = await db
    .update(loyaltyRedemptions)
    .set({ state, closedAt: now, updatedAt: now })
    .where(and(eq(loyaltyRedemptions.id, r.id), inArray(loyaltyRedemptions.state, from as Redemption["state"][])))
    .returning();
  if (!moved) return false;
  await putBack(db, r.lots);
  await db.update(loyaltyMembers).set({ tokens: sql`${loyaltyMembers.tokens} + ${r.tokens}`, updatedAt: now }).where(and(eq(loyaltyMembers.programId, r.programId), eq(loyaltyMembers.customerId, r.customerId)));
  await db.insert(loyaltyTokenLedger).values(ledger(r.programId, r.customerId, actor, { kind: "release", tokens: r.tokens, orderId: r.orderId, reason: `${reason} (${r.code})`, createdAt: now }));
  if (r.rewardId) await db.update(loyaltyRewards).set({ stock: sql`${loyaltyRewards.stock} + 1` }).where(and(eq(loyaltyRewards.id, r.rewardId), sql`${loyaltyRewards.stock} is not null`));
  // Tokens put back into a lot that has since expired leave again straight away.
  await expireDueLots(db, r.programId, r.customerId, now, actor);
  return true;
}

const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => CODE_LETTERS[b % CODE_LETTERS.length]).join("");

/**
 * Reserves a reward for the guest (spec 10.5): checks it's live and that they qualify, takes its
 * tokens out of their wallet earliest-expiring first and holds them for RESERVE_MINUTES. The same
 * idempotency key returns the same redemption instead of reserving twice. The member row lock makes
 * concurrent attempts wait their turn, so one balance can't be spent twice.
 */
export async function reserveReward(db: Db, programId: string, customerId: string, rewardId: string, idempotencyKey: string, now = new Date(), actor: Actor = SYSTEM): Promise<Redemption> {
  if (!/^[\w-]{8,80}$/.test(idempotencyKey)) throw fail(400, "Send an idempotency key");
  const active = await activeConfig(db, programId);
  if (!active?.enabled) throw fail(404, "Rewards aren't available here yet");
  const member = await lockMember(db, programId, customerId);
  const [again] = await db.select().from(loyaltyRedemptions).where(and(and(eq(loyaltyRedemptions.programId, programId), eq(loyaltyRedemptions.customerId, customerId)), eq(loyaltyRedemptions.idempotencyKey, idempotencyKey)));
  if (again) return again;
  await releaseStale(db, programId, customerId, now);
  await expireDueLots(db, programId, customerId, now);

  const [reward] = await db.select().from(loyaltyRewards).where(and(eq(loyaltyRewards.id, rewardId), eq(loyaltyRewards.programId, programId))).for("update");
  if (!reward || !live(reward, now)) throw fail(404, "This reward isn't available");
  if (levelFor(active.config, wholeXp(member.xpMilli)).level < reward.minLevel) throw fail(403, "This reward needs a higher level");
  if (reward.perGuestLimit !== null && ((await usedCounts(db, programId, customerId, [reward.id])).get(reward.id) ?? 0) >= reward.perGuestLimit) throw fail(409, "You've already used this reward as many times as it allows");
  const [fresh] = await db.select({ tokens: loyaltyMembers.tokens }).from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  if ((fresh?.tokens ?? 0) < reward.tokens) throw fail(409, "Not enough tokens");

  const lots = await takeEarliestExpiring(db, programId, customerId, reward.tokens, now);
  const id = newId("loyaltyRedemption");
  const [row] = await db
    .insert(loyaltyRedemptions)
    .values({
      id,
      programId,
      customerId,
      rewardId: reward.id,
      reward: { kind: reward.kind, name: reward.name, valueMinor: reward.valueMinor, costMinor: reward.costMinor, productId: reward.productId, minOrderMinor: reward.minOrderMinor },
      tokens: reward.tokens,
      lots,
      state: "reserved",
      idempotencyKey,
      code: newCode(),
      reservedUntil: new Date(now.getTime() + RESERVE_MINUTES * 60_000),
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  await db.update(loyaltyMembers).set({ tokens: sql`${loyaltyMembers.tokens} - ${reward.tokens}`, updatedAt: now }).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  await db.insert(loyaltyTokenLedger).values(ledger(programId, customerId, actor, { kind: "reserve", tokens: -reward.tokens, reason: `Reserved ${reward.name.en} (${row!.code})`, createdAt: now }));
  if (reward.stock !== null) await db.update(loyaltyRewards).set({ stock: reward.stock - 1 }).where(eq(loyaltyRewards.id, reward.id));
  return row!;
}

async function redemptionOf(db: Db, programId: string, id: string) {
  const [r] = await db.select().from(loyaltyRedemptions).where(and(eq(loyaltyRedemptions.id, id), eq(loyaltyRedemptions.programId, programId)));
  if (!r) throw fail(404, "Redemption not found");
  return r;
}

/**
 * Finalizes a reservation (spec 10.5): the tokens are spent. Optionally ties it to the order it paid
 * for. A reservation past its window comes back "expired" (tokens returned): check the state.
 */
export async function confirmRedemption(db: Db, programId: string, id: string, opts: { orderId?: string | null; customerId?: string } = {}, now = new Date(), actor: Actor = SYSTEM): Promise<Redemption> {
  const r = await redemptionOf(db, programId, id);
  if (opts.customerId && r.customerId !== opts.customerId) throw fail(404, "Redemption not found");
  await lockMember(db, programId, r.customerId);
  if (r.state === "confirmed" || r.state === "fulfilled") return r;
  if (r.state !== "reserved") throw fail(409, `This reward was ${r.state}`);
  if (r.reservedUntil <= now) {
    // Returned, not thrown: throwing would roll the give-back away with the caller's transaction.
    await giveBack(db, r, "expired", now, SYSTEM, "Checkout didn't finish in time");
    return redemptionOf(db, programId, id);
  }
  const [row] = await db
    .update(loyaltyRedemptions)
    .set({ state: "confirmed", confirmedAt: now, updatedAt: now, ...(opts.orderId ? { orderId: opts.orderId } : {}) })
    .where(and(eq(loyaltyRedemptions.id, id), eq(loyaltyRedemptions.state, "reserved")))
    .returning();
  if (!row) return redemptionOf(db, programId, id);
  await db.insert(loyaltyTokenLedger).values(ledger(programId, r.customerId, actor, { kind: "redeem", tokens: 0, orderId: opts.orderId ?? null, reason: `Redeemed ${r.reward.name.en} (${r.code})`, createdAt: now }));
  await checkAchievements(db, programId, r.customerId, { now });
  return row;
}

/**
 * A reserved discount a guest is spending on an online order (spec 10.4): theirs, still held, a
 * discount, and the order meets its minimum. Changes nothing; the caller confirms it with the order
 * id once the order is recorded. Pass lock when checking inside the order's transaction.
 */
export async function checkoutReward(db: Db, programId: string, customerId: string, redemptionId: unknown, subtotal: number, now = new Date(), opts: { lock?: boolean } = {}): Promise<{ redemption: Redemption; discount: number }> {
  if (typeof redemptionId !== "string" || !/^[\w-]{1,64}$/.test(redemptionId)) throw fail(404, "Redemption not found");
  const active = await activeConfig(db, programId);
  if (!active?.enabled) throw fail(404, "Rewards aren't available here yet");
  if (opts.lock) await lockMember(db, programId, customerId);
  const r = await redemptionOf(db, programId, redemptionId);
  if (r.customerId !== customerId) throw fail(404, "Redemption not found");
  if (r.state === "confirmed" || r.state === "fulfilled") throw fail(409, "This reward was already used");
  if (r.state !== "reserved") throw fail(409, `This reward was ${r.state}`);
  if (r.reservedUntil <= now) throw fail(409, "Your reward hold ran out. Choose the reward again");
  if (r.reward.kind !== "discount") throw fail(422, "This reward is used at the restaurant, not online");
  if (subtotal < r.reward.minOrderMinor) throw fail(422, `Add ${money(r.reward.minOrderMinor - subtotal)} more to use this reward`);
  return { redemption: r, discount: Math.min(r.reward.valueMinor, subtotal) };
}

const money = (n: number) => (n / 100).toFixed(2).replace(/\.00$/, "");

/** Staff handed the reward over. */
export async function fulfillRedemption(db: Db, programId: string, id: string, now = new Date()): Promise<Redemption> {
  const r = await redemptionOf(db, programId, id);
  if (r.state === "fulfilled") return r;
  if (r.state !== "confirmed") throw fail(409, r.state === "reserved" ? "Confirm the reward first" : `This reward was ${r.state}`);
  const [row] = await db.update(loyaltyRedemptions).set({ state: "fulfilled", updatedAt: now }).where(eq(loyaltyRedemptions.id, id)).returning();
  return row!;
}

/** The guest or checkout gave up: the tokens go back. Confirmed redemptions are reversed instead (staff). */
export async function cancelRedemption(db: Db, programId: string, id: string, opts: { customerId?: string; reverse?: boolean; reason?: string } = {}, now = new Date(), actor: Actor = SYSTEM): Promise<Redemption> {
  const r = await redemptionOf(db, programId, id);
  if (opts.customerId && r.customerId !== opts.customerId) throw fail(404, "Redemption not found");
  await lockMember(db, programId, r.customerId);
  if (r.state === "reserved") await giveBack(db, r, "cancelled", now, actor, opts.reason ?? "Cancelled");
  else if ((r.state === "confirmed" || r.state === "fulfilled") && opts.reverse) await giveBack(db, r, "reversed", now, actor, opts.reason ?? "Reversed");
  else if (r.state === "confirmed" || r.state === "fulfilled") throw fail(409, "This reward was already used");
  return redemptionOf(db, programId, id);
}

/** Gives back the reward spent on an order when that order is cancelled. */
export async function reverseRedemptionsForOrder(db: Db, orderId: string, now = new Date()) {
  const rows = await db.select().from(loyaltyRedemptions).where(and(eq(loyaltyRedemptions.orderId, orderId), inArray(loyaltyRedemptions.state, ["reserved", "confirmed", "fulfilled"])));
  for (const r of rows) {
    await lockMember(db, r.programId, r.customerId);
    await giveBack(db, r, r.state === "reserved" ? "cancelled" : "reversed", now, SYSTEM, "Order cancelled");
  }
}

export async function guestRedemptions(db: Db, programId: string, customerId: string, limit = 30) {
  return db.select().from(loyaltyRedemptions).where(and(eq(loyaltyRedemptions.programId, programId), eq(loyaltyRedemptions.customerId, customerId))).orderBy(desc(loyaltyRedemptions.createdAt)).limit(limit);
}

/** Finds a guest's live redemption by the code they show at the till. */
export async function redemptionByCode(db: Db, programId: string, code: string) {
  const [r] = await db
    .select()
    .from(loyaltyRedemptions)
    .where(and(eq(loyaltyRedemptions.programId, programId), eq(loyaltyRedemptions.code, code.trim().toUpperCase())))
    .orderBy(desc(loyaltyRedemptions.createdAt))
    .limit(1);
  if (!r) throw fail(404, "No reward with that code");
  return r;
}

/* ---------------------------------------------------------------- staff adjustments */

export const ADJUST_REASONS = ["goodwill", "complaint", "correction", "missing_order", "fraud", "migration", "other"] as const;
export type AdjustReason = (typeof ADJUST_REASONS)[number];

/**
 * A staff correction to a guest's tokens and/or XP (spec 13.3): never a direct balance edit, always
 * ledger rows with a reason code and note. Added tokens are a new lot with the program's validity;
 * removed tokens come out earliest-expiring first and can't take the wallet below zero.
 */
export async function adjustMember(
  db: Db,
  programId: string,
  customerId: string,
  input: { tokens: number; xp: number; reason: AdjustReason; note: string },
  actor: Actor,
  now = new Date(),
) {
  if (!ADJUST_REASONS.includes(input.reason)) throw fail(400, "Pick a reason");
  if (!input.note.trim()) throw fail(400, "Write a note saying why");
  if (!Number.isInteger(input.tokens) || !Number.isInteger(input.xp) || Math.abs(input.tokens) > 100_000 || Math.abs(input.xp) > 10_000_000) throw fail(400, "Type whole numbers");
  if (!input.tokens && !input.xp) throw fail(400, "Change the tokens, the XP or both");
  const active = await activeConfig(db, programId);
  if (!active) throw fail(409, "Save the loyalty settings first");
  await lockMember(db, programId, customerId);
  await releaseStale(db, programId, customerId, now);
  await expireDueLots(db, programId, customerId, now);
  const [m] = await db.select().from(loyaltyMembers).where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  const reason = `${input.reason}: ${input.note.trim().slice(0, 300)}`;

  if (input.tokens > 0) {
    const lotId = newId("loyaltyEntry");
    const validity = active.config.tokenValidityMonths;
    await db.insert(loyaltyTokenLots).values({ id: lotId, programId, customerId, orderId: null, tokens: input.tokens, remaining: input.tokens, issuedAt: now, expiresAt: validity == null ? null : addMonths(now, validity) });
    await db.insert(loyaltyTokenLedger).values(ledger(programId, customerId, actor, { kind: "adjust", tokens: input.tokens, lotId, reason, createdAt: now }));
  } else if (input.tokens < 0) {
    if (m!.tokens + input.tokens < 0) throw fail(409, "That takes more tokens than the guest has");
    await takeEarliestExpiring(db, programId, customerId, -input.tokens, now);
    await db.insert(loyaltyTokenLedger).values(ledger(programId, customerId, actor, { kind: "adjust", tokens: input.tokens, reason, createdAt: now }));
  }
  if (input.xp) {
    if (m!.xpMilli + input.xp * XP_SCALE < 0) throw fail(409, "That takes more XP than the guest has");
    await db.insert(loyaltyXpLedger).values({ id: newId("loyaltyEntry"), programId, customerId, kind: "adjust", xpMilli: input.xp * XP_SCALE, reason, actorKind: actor.kind, actorId: actor.id, createdAt: now });
  }
  await db
    .update(loyaltyMembers)
    .set({ tokens: sql`${loyaltyMembers.tokens} + ${input.tokens}`, xpMilli: sql`${loyaltyMembers.xpMilli} + ${input.xp * XP_SCALE}`, updatedAt: now })
    .where(and(eq(loyaltyMembers.programId, programId), eq(loyaltyMembers.customerId, customerId)));
  // Added XP can reach a level achievement.
  if (input.xp > 0) {
    await checkAchievements(db, programId, customerId, { now, actor });
    await collectStamps(db, programId, customerId, { now });
  }
}

/* ---------------------------------------------------------------- daily sweep */

/** Once a day: every wallet with an expired lot or a stale reservation is brought up to date. */
export async function runLoyaltySweep(db: Db, now = new Date()) {
  const lots = await db
    .selectDistinct({ programId: loyaltyTokenLots.programId, customerId: loyaltyTokenLots.customerId })
    .from(loyaltyTokenLots)
    .where(and(gt(loyaltyTokenLots.remaining, 0), lte(loyaltyTokenLots.expiresAt, now)));
  const held = await db
    .selectDistinct({ programId: loyaltyRedemptions.programId, customerId: loyaltyRedemptions.customerId })
    .from(loyaltyRedemptions)
    .where(and(eq(loyaltyRedemptions.state, "reserved"), lte(loyaltyRedemptions.reservedUntil, now)));
  const guests = new Map([...lots, ...held].map((g) => [`${g.programId}:${g.customerId}`, g]));
  for (const { programId, customerId } of guests.values()) await db.transaction(async (tx) => settleWallet(tx as unknown as Db, programId, customerId, now));
  return { wallets: guests.size };
}
