import { and, asc, eq, gte, isNotNull, lte, ne } from "drizzle-orm";
import { configProblems, simulateProgram, type LoyaltyConfig, type OrderInput, type SimulationResult } from "@crumb/loyalty";
import { programOrders } from "./loyalty-programs";
import { schema, type Db } from "@menu/db";
import { activeConfig } from "./loyalty";

const { coreOrders } = schema;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

/** The longest history a simulation replays, and how many orders at most (newest kept). */
export const SIMULATION_MAX_DAYS = 730;
export const SIMULATION_MAX_ORDERS = 200_000;

export interface Simulation {
  from: string;
  to: string;
  /** True when the window held more orders than a simulation reads (the oldest were left out). */
  trimmed: boolean;
  /** The draft configuration's result. */
  draft: SimulationResult;
  /** The live configuration on the same orders, for comparison (null when none was ever saved). */
  current: SimulationResult | null;
}

/**
 * The program simulator: replays the organization's real orders of the last `days` (every order
 * with a guest on it that wasn't cancelled, from before the program started too) under a draft
 * configuration and under the live one, in memory. Nothing is saved. Orders alone: bonus XP from
 * badges and challenges, staff corrections and token spending are not in it.
 */
export async function simulateConfig(db: Db, programId: string, draft: unknown, days = 365, now = new Date()): Promise<Simulation> {
  if (!draft || typeof draft !== "object" || Array.isArray(draft)) throw fail(400, "The loyalty settings aren't in the right shape");
  let problems: string[];
  try {
    problems = configProblems(draft as LoyaltyConfig);
  } catch {
    problems = ["The loyalty settings aren't in the right shape"];
  }
  if (problems.length) throw fail(400, problems.join(". "));
  if (!Number.isInteger(days) || days < 7 || days > SIMULATION_MAX_DAYS) throw fail(400, `Simulate 7 to ${SIMULATION_MAX_DAYS} days`);
  const from = new Date(now.getTime() - days * 86_400_000);
  const rows = await db
    .select({ customerId: coreOrders.customerId, placedAt: coreOrders.placedAt, subtotal: coreOrders.subtotal, discount: coreOrders.discount, deliveryFee: coreOrders.deliveryFee })
    .from(coreOrders)
    .where(and(programOrders(db, programId), isNotNull(coreOrders.customerId), ne(coreOrders.commercialState, "cancelled"), gte(coreOrders.placedAt, from), lte(coreOrders.placedAt, now)))
    .orderBy(asc(coreOrders.placedAt))
    .limit(SIMULATION_MAX_ORDERS + 1);
  const trimmed = rows.length > SIMULATION_MAX_ORDERS;
  const byGuest = new Map<string, OrderInput[]>();
  for (const r of trimmed ? rows.slice(1) : rows) {
    const list = byGuest.get(r.customerId!) ?? [];
    list.push({ placedAt: r.placedAt, subtotal: r.subtotal, discount: r.discount, deliveryFee: r.deliveryFee });
    byGuest.set(r.customerId!, list);
  }
  const guests = [...byGuest.values()];
  const live = await activeConfig(db, programId);
  return {
    from: from.toISOString(),
    to: now.toISOString(),
    trimmed,
    draft: simulateProgram(draft as LoyaltyConfig, guests),
    current: live ? simulateProgram(live.config, guests) : null,
  };
}
