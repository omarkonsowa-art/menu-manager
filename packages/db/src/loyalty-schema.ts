import { bigint, boolean, index, integer, jsonb, pgSchema, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { AccrualState, LoyaltyConfig, StreakState } from "@crumb/loyalty";
import { coreCustomers, coreOrders, organizations } from "./schema";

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
 * Every saved program configuration, numbered per organization. The newest is in force; each
 * processed order keeps the version it used, so changes never rewrite history (spec 3, 5.3).
 */
export const loyaltyConfigVersions = loyalty.table(
  "config_versions",
  {
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    enabled: boolean("enabled").notNull(),
    config: jsonb("config").$type<LoyaltyConfig>().notNull(),
    note: text("note"),
    actorKind: text("actor_kind", { enum: ["user", "staff", "system", "integration"] }).notNull(),
    actorId: text("actor_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.version] })],
);

/**
 * A guest's loyalty state, derived from their processed orders and ledgers for fast reads: lifetime
 * XP (thousandths), token accrual carry, streak, and the token balance. Rebuilt by replaying their
 * orders whenever history changes, and checked against the ledgers (spec test J).
 */
export const loyaltyMembers = loyalty.table(
  "members",
  {
    customerId: text("customer_id").primaryKey().references(() => coreCustomers.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    xpMilli: big("xp_milli").notNull().default(0),
    accrual: jsonb("accrual").$type<AccrualState>().notNull(),
    streak: jsonb("streak").$type<StreakState>().notNull(),
    /** Tokens released and not yet spent, expired or taken back. Can dip below zero after a refund. */
    tokens: integer("tokens").notNull().default(0),
    joinedAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("members_org").on(t.organizationId)],
);

/**
 * One row per order the engine has seen: the idempotency key (spec 19) and what the order earned
 * the last time the guest's history was replayed. Reversed orders stay, marked, so a replay skips them.
 */
export const loyaltyOrders = loyalty.table(
  "orders",
  {
    orderId: text("order_id").primaryKey().references(() => coreOrders.id, { onDelete: "cascade" }),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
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
  (t) => [index("orders_customer_time").on(t.customerId, t.placedAt)],
);

/** Append-only XP ledger (spec 4.4). XP in thousandths; a replay that changes an order's XP adds a correction row. */
export const loyaltyXpLedger = loyalty.table(
  "xp_ledger",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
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
  (t) => [index("xp_ledger_customer_time").on(t.customerId, t.createdAt)],
);

/**
 * Append-only token ledger (spec 5.5). `value` is reward value in value units (minor x 10,000) and
 * `tokens` whole tokens. accrue: value earned (pending until released); issue: tokens released to
 * the wallet (a lot); reverse/recalc: corrections; redeem, expire and adjust come with later phases.
 */
export const loyaltyTokenLedger = loyalty.table(
  "token_ledger",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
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
  (t) => [index("token_ledger_customer_time").on(t.customerId, t.createdAt)],
);

/** Tokens released together, with their expiry, spent earliest-expiring first (spec 5.6). */
export const loyaltyTokenLots = loyalty.table(
  "token_lots",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    tokens: integer("tokens").notNull(),
    remaining: integer("remaining").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
  },
  (t) => [index("token_lots_customer_expiry").on(t.customerId, t.expiresAt)],
);
