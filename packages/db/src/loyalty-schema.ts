import { bigint, boolean, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { AccrualState, LoyaltyConfig, StreakState } from "@crumb/loyalty";
import { brands, coreCustomers, coreOrders, organizations } from "./schema";

/*
 * Crumb Loyalty's tables (gamified engine, docs/loyalty/README.md): XP and tokens, with their own
 * Postgres schema and migration sequence (packages/db/migrations-loyalty, npm run
 * db:generate:loyalty), like Dispatch. Customers and orders come from Core; Loyalty keeps config
 * versions, guest state and append-only ledgers. Core and Menu tables never reference these.
 */
export const loyalty = pgSchema("loyalty");

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

/* ------------------------------------------------------------------ gamified engine (spec Dec 2026) */

const big = (name: string) => bigint(name, { mode: "number" });

/**
 * A loyalty program: its own settings, rewards, badges, challenges, experiments and guest balances.
 * Every brand has one, and a brand earns only in its own (Omar, Dec 2026: brands separate for now).
 * Several brands can share one program later, so guests earn and spend across them: that is only a
 * matter of pointing those brands at the same program in program_brands.
 */
export const loyaltyPrograms = loyalty.table(
  "programs",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("programs_org").on(t.organizationId)],
);

/** Which program each brand earns in. One row per brand; made with the brand's first use of loyalty. */
export const loyaltyProgramBrands = loyalty.table(
  "program_brands",
  {
    brandId: text("brand_id").primaryKey().references(() => brands.id, { onDelete: "cascade" }),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
  },
  (t) => [index("program_brands_program").on(t.programId)],
);

/**
 * Every saved program configuration, numbered per program. The newest is in force; each
 * processed order keeps the version it used, so changes never rewrite history (spec 3, 5.3).
 */
export const loyaltyConfigVersions = loyalty.table(
  "config_versions",
  {
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    enabled: boolean("enabled").notNull(),
    config: jsonb("config").$type<LoyaltyConfig>().notNull(),
    note: text("note"),
    /** Set on a version saved for an experiment's test group: never the program's live settings. */
    experimentId: text("experiment_id"),
    actorKind: text("actor_kind", { enum: ["user", "staff", "system", "integration"] }).notNull(),
    actorId: text("actor_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.programId, t.version] })],
);

/**
 * A guest's loyalty state, derived from their processed orders and ledgers for fast reads: lifetime
 * XP (thousandths), token accrual carry, streak, and the token balance. Rebuilt by replaying their
 * orders whenever history changes, and checked against the ledgers (spec test J).
 */
export const loyaltyMembers = loyalty.table(
  "members",
  {
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    xpMilli: big("xp_milli").notNull().default(0),
    accrual: jsonb("accrual").$type<AccrualState>().notNull(),
    streak: jsonb("streak").$type<StreakState>().notNull(),
    /** Tokens released and not yet spent, expired or taken back. Can dip below zero after a refund. */
    tokens: integer("tokens").notNull().default(0),
    /** Stamp pieces ever collected (a high-water mark: a refund never takes a piece back). */
    stampPieces: integer("stamp_pieces").notNull().default(0),
    joinedAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.programId, t.customerId] })],
);

/**
 * One row per order the engine has seen: the idempotency key (spec 19) and what the order earned
 * the last time the guest's history was replayed. Reversed orders stay, marked, so a replay skips them.
 */
export const loyaltyOrders = loyalty.table(
  "orders",
  {
    orderId: text("order_id").primaryKey().references(() => coreOrders.id, { onDelete: "cascade" }),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    configVersion: integer("config_version").notNull(),
    placedAt: timestamp("placed_at", { withTimezone: true }).notNull(),
    day: text("day").notNull(),
    eligibleMinor: integer("eligible_minor").notNull(),
    multiplierPct: integer("multiplier_pct").notNull(),
    baseXpMilli: big("base_xp_milli").notNull(),
    xpMilli: big("xp_milli").notNull(),
    /** Reward value this order accrued, in value units (minor x 10,000). */
    accruedValue: big("accrued_value").notNull(),
    tokensIssued: integer("tokens_issued").notNull(),
    reversedAt: timestamp("reversed_at", { withTimezone: true }),
    processedAt: createdAt(),
  },
  (t) => [index("orders_customer_time").on(t.programId, t.customerId, t.placedAt)],
);

/** Append-only XP ledger (spec 4.4). XP in thousandths; a replay that changes an order's XP adds a correction row. */
export const loyaltyXpLedger = loyalty.table(
  "xp_ledger",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    kind: text("kind", { enum: ["order", "reverse", "recalc", "adjust", "bonus"] }).notNull(),
    xpMilli: big("xp_milli").notNull(),
    multiplierPct: integer("multiplier_pct"),
    configVersion: integer("config_version"),
    reason: text("reason"),
    actorKind: text("actor_kind", { enum: ["user", "staff", "system", "integration"] }).notNull(),
    actorId: text("actor_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("xp_ledger_customer_time").on(t.programId, t.customerId, t.createdAt)],
);

/**
 * Append-only token ledger (spec 5.5). `value` is reward value in value units (minor x 10,000) and
 * `tokens` whole tokens. accrue: value earned (pending until released); issue: tokens released to
 * the wallet (a lot); reverse/recalc: corrections; reserve/release: tokens held for a redemption and
 * given back; redeem: a confirmed redemption (tokens 0, the reserve row already took them); expire:
 * lots past their date; adjust: staff corrections with a reason code.
 */
export const loyaltyTokenLedger = loyalty.table(
  "token_ledger",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    kind: text("kind", { enum: ["accrue", "issue", "reverse", "recalc", "redeem", "reserve", "release", "expire", "adjust", "promo"] }).notNull(),
    value: big("value").notNull().default(0),
    tokens: integer("tokens").notNull().default(0),
    lotId: text("lot_id"),
    configVersion: integer("config_version"),
    reason: text("reason"),
    actorKind: text("actor_kind", { enum: ["user", "staff", "system", "integration"] }).notNull(),
    actorId: text("actor_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("token_ledger_customer_time").on(t.programId, t.customerId, t.createdAt)],
);

/** Tokens released together, with their expiry, spent earliest-expiring first (spec 5.6). */
export const loyaltyTokenLots = loyalty.table(
  "token_lots",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    tokens: integer("tokens").notNull(),
    remaining: integer("remaining").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [index("token_lots_customer_expiry").on(t.programId, t.customerId, t.expiresAt)],
);

/**
 * The rewards marketplace (spec 10): what tokens buy. A fixed discount takes `valueMinor` off an
 * order; a product or other reward is handed over by staff. Drafts and archived rewards stay
 * hidden from guests; redemptions keep the price they were reserved at.
 */
export const loyaltyRewards = loyalty.table(
  "rewards",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["discount", "product", "other"] }).notNull(),
    name: jsonb("name").$type<{ en: string; ar: string }>().notNull(),
    description: jsonb("description").$type<{ en: string; ar: string }>().notNull(),
    tokens: integer("tokens").notNull(),
    /** Discount: money off the order. Product or other: its retail value, for reporting. Minor units. */
    valueMinor: integer("value_minor").notNull(),
    /** What fulfilling it costs the restaurant (estimate), minor units (spec 10.4). */
    costMinor: integer("cost_minor").notNull().default(0),
    /** Core product id, for product rewards. */
    productId: text("product_id"),
    minOrderMinor: integer("min_order_minor").notNull().default(0),
    minLevel: integer("min_level").notNull().default(1),
    /** Redemptions per guest, ever; null for no limit. */
    perGuestLimit: integer("per_guest_limit"),
    /** How many are left to give; null for no limit. */
    stock: integer("stock"),
    status: text("status", { enum: ["draft", "published", "archived"] }).notNull().default("draft"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("rewards_program").on(t.programId, t.status)],
);

/**
 * A guest spending tokens (spec 10.5): reserved while checkout runs, then confirmed (tokens gone),
 * or cancelled/expired (tokens back). `lots` records which lots the tokens came from, earliest
 * expiring first, so a release puts them back where they were.
 */
export const loyaltyRedemptions = loyalty.table(
  "redemptions",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    rewardId: text("reward_id").references(() => loyaltyRewards.id, { onDelete: "set null" }),
    /** Copied from the reward when reserved, so later edits don't change it. */
    reward: jsonb("reward").$type<{ kind: string; name: { en: string; ar: string }; valueMinor: number; costMinor: number; productId: string | null; minOrderMinor: number }>().notNull(),
    tokens: integer("tokens").notNull(),
    lots: jsonb("lots").$type<{ lotId: string; tokens: number }[]>().notNull(),
    state: text("state", { enum: ["reserved", "confirmed", "fulfilled", "cancelled", "expired", "reversed"] }).notNull(),
    /** Chosen by the caller so a retried request doesn't reserve twice. */
    idempotencyKey: text("idempotency_key").notNull(),
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    /** Short code staff type or read at the till. */
    code: text("code").notNull(),
    reservedUntil: timestamp("reserved_until", { withTimezone: true }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("redemptions_idempotency").on(t.programId, t.customerId, t.idempotencyKey), index("redemptions_customer_state").on(t.programId, t.customerId, t.state), index("redemptions_program_code").on(t.programId, t.code)],
);

/* ------------------------------------------------------------------ achievements (spec 9) */

/** What an achievement counts, and how many it needs: orders, spending (minor), streak days, level, redemptions, branches, dishes. */
export type AchievementRule = { kind: "orders" | "spend" | "streak" | "level" | "redemptions" | "branches" | "dishes"; target: number };

/**
 * Achievements a program offers (spec 9): recognition that runs apart from levels and tokens. One
 * unlocks once per guest and can give XP (never tokens: XP is not money, spec 4.3). Drafts and
 * archived ones stay hidden; dates make seasonal or limited-time ones.
 */
export const loyaltyAchievements = loyalty.table(
  "achievements",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    name: jsonb("name").$type<{ en: string; ar: string }>().notNull(),
    description: jsonb("description").$type<{ en: string; ar: string }>().notNull(),
    /** A short emoji or icon name the apps draw on the badge. */
    icon: text("icon").notNull().default("star"),
    rule: jsonb("rule").$type<AchievementRule>().notNull(),
    xpReward: integer("xp_reward").notNull().default(0),
    /** Hidden achievements show only once unlocked (surprises). */
    secret: boolean("secret").notNull().default(false),
    status: text("status", { enum: ["draft", "published", "archived"] }).notNull().default("draft"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("achievements_program").on(t.programId, t.status)],
);

/** A guest's unlocked achievement, once each (the unique index is the guard against double awards). */
export const loyaltyMemberAchievements = loyalty.table(
  "member_achievements",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    achievementId: text("achievement_id").notNull().references(() => loyaltyAchievements.id, { onDelete: "cascade" }),
    xpAwarded: integer("xp_awarded").notNull().default(0),
    /** The order that completed it, when one did. */
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    unlockedAt: timestamp("unlocked_at", { withTimezone: true }).notNull().defaultNow(),
    /** When the guest's app first showed the celebration (null until then). */
    seenAt: timestamp("seen_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("member_achievements_once").on(t.customerId, t.achievementId), index("member_achievements_customer").on(t.programId, t.customerId, t.unlockedAt)],
);

/* ------------------------------------------------------------------ challenges (spec 9) */

/** One goal inside a challenge: orders, spending (minor), different dishes or branches, or items from a menu category. */
export type ChallengeStep = { kind: "orders" | "spend" | "dishes" | "branches" | "category"; target: number; categoryId?: string | null };

/**
 * Time-boxed goals (spec 9): every step must be reached, counting only orders inside the challenge's
 * dates (and its period, for weekly or monthly ones that start over), at the chosen branches. A
 * completion gives XP once per guest and period, never tokens. minLevel targets a segment.
 */
export const loyaltyChallenges = loyalty.table(
  "challenges",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    name: jsonb("name").$type<{ en: string; ar: string }>().notNull(),
    description: jsonb("description").$type<{ en: string; ar: string }>().notNull(),
    icon: text("icon").notNull().default("🎯"),
    steps: jsonb("steps").$type<ChallengeStep[]>().notNull(),
    /** Empty: every branch. */
    branchIds: jsonb("branch_ids").$type<string[]>().notNull().default([]),
    /** once: one run between the dates; week (Saturday to Friday) or month: starts over each period. */
    period: text("period", { enum: ["once", "week", "month"] }).notNull().default("once"),
    minLevel: integer("min_level").notNull().default(1),
    xpReward: integer("xp_reward").notNull().default(0),
    status: text("status", { enum: ["draft", "published", "archived"] }).notNull().default("draft"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("challenges_program").on(t.programId, t.status)],
);

/** A guest's completed challenge, once per period (the unique index guards against double awards). */
export const loyaltyMemberChallenges = loyalty.table(
  "member_challenges",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    challengeId: text("challenge_id").notNull().references(() => loyaltyChallenges.id, { onDelete: "cascade" }),
    /** "all" for once-only challenges, else the first business day of the week or month. */
    period: text("period").notNull(),
    xpAwarded: integer("xp_awarded").notNull().default(0),
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull().defaultNow(),
    seenAt: timestamp("seen_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("member_challenges_once").on(t.customerId, t.challengeId, t.period), index("member_challenges_customer").on(t.programId, t.customerId, t.completedAt)],
);

/* ------------------------------------------------------------------ notifications (spec 15) */

export type LoyaltyNoticeKind = "tokens" | "level" | "rank" | "badge" | "challenge" | "expiring" | "stamp";

/**
 * What the program told a guest, newest first in the app's inbox. Every notice lands here; it also
 * goes out as a push only when the guest turned pushes on and hasn't muted its kind, outside their
 * quiet hours (it waits until they end) and within the daily cap. dedupeKey makes each one once.
 */
export const loyaltyNotifications = loyalty.table(
  "notifications",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    kind: text("kind").$type<LoyaltyNoticeKind>().notNull(),
    title: jsonb("title").$type<{ en: string; ar: string }>().notNull(),
    body: jsonb("body").$type<{ en: string; ar: string }>().notNull(),
    /** For the app: where a tap goes and what it's about. */
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    dedupeKey: text("dedupe_key").notNull(),
    /** off: in the inbox only; pending: waiting for sendAfter; sent; capped (daily limit reached); failed. */
    push: text("push", { enum: ["off", "pending", "sent", "capped", "failed"] }).notNull(),
    sendAfter: timestamp("send_after", { withTimezone: true }),
    pushedAt: timestamp("pushed_at", { withTimezone: true }),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("notifications_once").on(t.programId, t.customerId, t.dedupeKey), index("notifications_customer").on(t.programId, t.customerId, t.createdAt), index("notifications_due").on(t.push, t.sendAfter)],
);

/**
 * A guest's choices (spec 15): pushes are off until the guest turns them on in the app (consent),
 * kinds they muted, and quiet hours in the program's time zone (minutes after midnight; equal = none).
 */
export const loyaltyNoticePrefs = loyalty.table(
  "notice_prefs",
  {
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    push: boolean("push").notNull().default(false),
    muted: jsonb("muted").$type<LoyaltyNoticeKind[]>().notNull().default([]),
    quietStart: integer("quiet_start").notNull().default(22 * 60),
    quietEnd: integer("quiet_end").notNull().default(9 * 60),
    updatedAt: updatedAt(),
  },
  (t) => [primaryKey({ columns: [t.programId, t.customerId] })],
);

/* ------------------------------------------------------------------ experiments (spec Phase 5) */

/**
 * A/B test of earning settings: a fixed share of guests (picked by a hash of the guest and the
 * experiment, so the same guest always lands in the same group) earn under `config` while it runs;
 * everyone else keeps the live settings. Starting it saves `config` as its own config version, so
 * orders keep the settings they earned under. One running per program.
 */
export const loyaltyExperiments = loyalty.table(
  "experiments",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    note: text("note"),
    /** The test group's settings (only the earning parts may differ from the live ones). */
    config: jsonb("config").$type<LoyaltyConfig>().notNull(),
    /** Share of guests in the test group, in basis points (1,000 = 10%). */
    shareBp: integer("share_bp").notNull(),
    status: text("status", { enum: ["draft", "running", "ended"] }).notNull().default("draft"),
    /** The config version saved for the test group when it started. */
    configVersion: integer("config_version"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("experiments_program").on(t.programId, t.status)],
);

/**
 * The stamp series of a program's passport, in order: a guest's first stamp is the first active
 * one, and the series repeats once they have all of them. `art` names a design the apps ship
 * (qaitbay, tram, bridge, library…). `revealOrder` is the order its pieces appear in (0-based).
 * Stamps are archived, never deleted, because stamp books point at them.
 */
export const loyaltyStamps = loyalty.table(
  "stamps",
  {
    id: text("id").primaryKey(),
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    name: jsonb("name").$type<{ en: string; ar: string }>().notNull(),
    art: text("art").notNull(),
    revealOrder: jsonb("reveal_order").$type<number[]>(),
    status: text("status", { enum: ["active", "archived"] }).notNull().default("active"),
    sort: integer("sort").notNull().default(0),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("stamps_program").on(t.programId, t.status)],
);

/** A guest's stamp book: each finished stamp, numbered from 1, with the design it was and when it was finished. */
export const loyaltyMemberStamps = loyalty.table(
  "member_stamps",
  {
    programId: text("program_id").notNull().references(() => loyaltyPrograms.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    /** Null when the program had no stamp designs then (a plain stamp). */
    stampId: text("stamp_id").references(() => loyaltyStamps.id, { onDelete: "set null" }),
    orderId: text("order_id"),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.programId, t.customerId, t.number] })],
);
