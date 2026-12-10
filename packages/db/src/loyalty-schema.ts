import { boolean, index, integer, pgSchema, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { coreCustomers, coreOrders, organizations } from "./schema";

/*
 * Crumb Loyalty's tables: guest points, earned on orders and spent as money off. Their own Postgres
 * schema and their own migration sequence (packages/db/migrations-loyalty, npm run
 * db:generate:loyalty), like Dispatch. Customers and orders come from Core; Loyalty only keeps
 * the program's rules and the points ledger. Core and Menu tables never reference these.
 */
export const loyalty = pgSchema("loyalty");

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();

/**
 * One points program per organization (customers are per organization, so points are too). No row,
 * or enabled false, means orders earn nothing. Money in minor units.
 */
export const loyaltyPrograms = loyalty.table("programs", {
  organizationId: text("organization_id").primaryKey().references(() => organizations.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  /**
   * Points per pound of food (after discounts, without the delivery fee), in thousandths, so a
   * rate like 7.493 points per pound is 7493. Whole points per order, rounded down.
   */
  earnRateMilli: integer("earn_rate_milli").notNull().default(1000),
  /**
   * Streak: ordering on consecutive local days (the branch's timezone) multiplies the points. Each
   * day in a row adds streakStepPct percent, up to streakMaxPct (the whole multiplier, 150 = x1.5).
   * A missed day starts again at x1. streakStepPct 0 turns streaks off.
   */
  streakStepPct: integer("streak_step_pct").notNull().default(10),
  streakMaxPct: integer("streak_max_pct").notNull().default(150),
  /** Spending this many points takes redeemValue (minor units) off an order. */
  redeemPoints: integer("redeem_points").notNull().default(1000),
  redeemValue: integer("redeem_value").notNull().default(1000),
  /** Fewest points a guest can spend at once. */
  minRedeem: integer("min_redeem").notNull().default(1000),
  /** Earned points lapse this many months later; null means never. */
  expiryMonths: integer("expiry_months").default(12),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * The points ledger: every change to a guest's points is one row, and the balance is their sum.
 * Points are signed (earn and adjust up are positive; redeem, reverse and expire are negative). An
 * order earns once and is reversed at most once (partial unique index).
 */
export const loyaltyEntries = loyalty.table(
  "entries",
  {
    id: text("id").primaryKey(),
    organizationId: text("organization_id").notNull().references(() => organizations.id, { onDelete: "cascade" }),
    customerId: text("customer_id").notNull().references(() => coreCustomers.id, { onDelete: "cascade" }),
    orderId: text("order_id").references(() => coreOrders.id, { onDelete: "set null" }),
    kind: text("kind", { enum: ["earn", "redeem", "reverse", "adjust", "expire"] }).notNull(),
    points: integer("points").notNull(),
    /** For earned points: the order's local day (YYYY-MM-DD), the streak it made and its multiplier (100 = x1). */
    day: text("day"),
    streakDays: integer("streak_days"),
    multiplierPct: integer("multiplier_pct"),
    /** For earned points: when they lapse, from the program's expiry at the time. */
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    reason: text("reason"),
    actorKind: text("actor_kind", { enum: ["user", "staff", "system", "integration"] }).notNull(),
    actorId: text("actor_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    index("entries_customer_time").on(t.customerId, t.createdAt),
    index("entries_customer_day").on(t.customerId, t.day),
    uniqueIndex("entries_order_once").on(t.orderId, t.kind).where(sql`${t.kind} in ('earn', 'reverse')`),
  ],
);
