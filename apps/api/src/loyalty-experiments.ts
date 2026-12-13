import { and, asc, desc, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import { newId, type Actor } from "@crumb/core";
import { configProblems, type LoyaltyConfig } from "@crumb/loyalty";
import { schema, type Db } from "@menu/db";
import { activeConfig, inTestGroup, nextConfigVersion } from "./loyalty";

const { loyaltyExperiments, loyaltyConfigVersions, loyaltyOrders, loyaltyRedemptions } = schema;
const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

export type Experiment = typeof loyaltyExperiments.$inferSelect;

/** The earning settings an experiment may change; everything else stays as the live settings. */
export const EXPERIMENT_KEYS = ["rewardRateBp", "issuance", "xpRateMilli", "streak"] as const;
/** Test group size: 1% to 50% of guests. */
export const MIN_SHARE_BP = 100;
export const MAX_SHARE_BP = 5_000;

/** JSON with object keys sorted: Postgres jsonb doesn't keep key order. */
const canon = (v: unknown): string =>
  Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}` : JSON.stringify(v ?? null);

/** The settings outside EXPERIMENT_KEYS that differ from the live ones. */
export function lockedChanges(live: LoyaltyConfig, draft: LoyaltyConfig): string[] {
  const keys = new Set([...Object.keys(live), ...Object.keys(draft)]);
  return [...keys].filter((k) => !(EXPERIMENT_KEYS as readonly string[]).includes(k) && canon((live as unknown as Record<string, unknown>)[k]) !== canon((draft as unknown as Record<string, unknown>)[k]));
}

/** Checks what staff typed: { name, note?, config, shareBp }. */
function nameAndNote(body: Record<string, unknown>) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 80) throw fail(400, "Give the experiment a name, up to 80 characters");
  if (body.note != null && (typeof body.note !== "string" || body.note.length > 500)) throw fail(400, "A note is text up to 500 characters");
  return { name, note: (body.note as string | null | undefined)?.trim() || null };
}

export function experimentInput(body: Record<string, unknown>, live: LoyaltyConfig) {
  const { name, note } = nameAndNote(body);
  const shareBp = body.shareBp;
  if (typeof shareBp !== "number" || !Number.isInteger(shareBp) || shareBp < MIN_SHARE_BP || shareBp > MAX_SHARE_BP) throw fail(400, "The test group is 1% to 50% of guests");
  if (!body.config || typeof body.config !== "object" || Array.isArray(body.config)) throw fail(400, "The loyalty settings aren't in the right shape");
  const config = body.config as LoyaltyConfig;
  let problems: string[];
  try {
    problems = configProblems(config);
  } catch {
    problems = ["The loyalty settings aren't in the right shape"];
  }
  if (problems.length) throw fail(400, problems.join(". "));
  if (lockedChanges(live, config).length) throw fail(400, "An experiment can only change the reward rate, when tokens drop, XP per pound and the streak");
  if (EXPERIMENT_KEYS.every((k) => canon(config[k]) === canon(live[k]))) throw fail(400, "Change at least one setting from the live ones");
  return { name, note, config, shareBp };
}

const liveOrFail = async (db: Db, organizationId: string) => {
  const live = await activeConfig(db, organizationId);
  if (!live?.enabled) throw fail(409, "Switch the program on before testing settings");
  return live;
};

export async function listExperiments(db: Db, organizationId: string): Promise<Experiment[]> {
  return db.select().from(loyaltyExperiments).where(eq(loyaltyExperiments.organizationId, organizationId)).orderBy(desc(loyaltyExperiments.createdAt));
}

async function one(db: Db, organizationId: string, id: string): Promise<Experiment> {
  const [x] = await db.select().from(loyaltyExperiments).where(and(eq(loyaltyExperiments.organizationId, organizationId), eq(loyaltyExperiments.id, id)));
  if (!x) throw fail(404, "Experiment not found");
  return x;
}

export async function createExperiment(db: Db, organizationId: string, body: Record<string, unknown>, now = new Date()): Promise<Experiment> {
  const live = await liveOrFail(db, organizationId);
  const input = experimentInput(body, live.config);
  const [x] = await db.insert(loyaltyExperiments).values({ id: newId("loyaltyExperiment"), organizationId, ...input, createdAt: now, updatedAt: now }).returning();
  return x!;
}

/** A draft can change anything; a running or ended one only its name and note. */
export async function updateExperiment(db: Db, organizationId: string, id: string, body: Record<string, unknown>, now = new Date()): Promise<Experiment> {
  const x = await one(db, organizationId, id);
  if (x.status !== "draft") {
    const { name, note } = nameAndNote(body);
    const [u] = await db.update(loyaltyExperiments).set({ name, note, updatedAt: now }).where(eq(loyaltyExperiments.id, id)).returning();
    return u!;
  }
  const live = await liveOrFail(db, organizationId);
  const input = experimentInput(body, live.config);
  const [u] = await db.update(loyaltyExperiments).set({ ...input, updatedAt: now }).where(eq(loyaltyExperiments.id, id)).returning();
  return u!;
}

/**
 * Starts a draft: saves its settings as a config version of their own (so orders keep what they
 * earned under) and from now on its test group earns with them. One experiment runs at a time, and
 * the live settings can't change while it does. Run inside a transaction.
 */
export async function startExperiment(db: Db, organizationId: string, id: string, actor: Actor, now = new Date()): Promise<Experiment> {
  const x = await one(db, organizationId, id);
  if (x.status !== "draft") throw fail(409, "Only a draft can start");
  const [running] = await db.select({ id: loyaltyExperiments.id }).from(loyaltyExperiments).where(and(eq(loyaltyExperiments.organizationId, organizationId), eq(loyaltyExperiments.status, "running")));
  if (running) throw fail(409, "Another experiment is running. End it first");
  const live = await liveOrFail(db, organizationId);
  // The live settings may have changed since the draft was saved.
  if (lockedChanges(live.config, x.config).length) throw fail(409, "The live settings changed since this draft was made. Open it and save it again");
  const version = await nextConfigVersion(db, organizationId);
  await db.insert(loyaltyConfigVersions).values({ organizationId, version, enabled: true, config: x.config, note: `Experiment: ${x.name}`, experimentId: x.id, actorKind: actor.kind, actorId: actor.id, createdAt: now });
  const [u] = await db.update(loyaltyExperiments).set({ status: "running", configVersion: version, startedAt: now, updatedAt: now }).where(eq(loyaltyExperiments.id, id)).returning();
  return u!;
}

/** Ends a running experiment: from now on everyone earns with the live settings. What was earned stays. */
export async function endExperiment(db: Db, organizationId: string, id: string, now = new Date()): Promise<Experiment> {
  const x = await one(db, organizationId, id);
  if (x.status !== "running") throw fail(409, "Only a running experiment can end");
  const [u] = await db.update(loyaltyExperiments).set({ status: "ended", endedAt: now, updatedAt: now }).where(eq(loyaltyExperiments.id, id)).returning();
  return u!;
}

export interface GroupResult {
  guests: number;
  orders: number;
  ordersPerGuest: number;
  /** Eligible spending per guest (minor units). */
  spendPerGuestMinor: number;
  /** Guests with two or more orders, basis points of the group's guests. */
  repeatBp: number;
  tokensIssued: number;
  /** Released tokens' value as basis points of the group's eligible spending. */
  costBp: number;
  avgMultiplierPct: number;
  redemptions: number;
}

/**
 * How the two groups did while the experiment ran: guests who ordered in that time, split by the
 * same hash that chose their settings. Small groups swing a lot: the answer says how many guests
 * each has so nobody reads too much into a handful.
 */
export async function experimentResults(db: Db, organizationId: string, id: string, now = new Date()) {
  const x = await one(db, organizationId, id);
  if (!x.startedAt) return { experiment: x, control: null, test: null };
  const until = x.endedAt ?? now;
  const live = await activeConfig(db, organizationId);
  const tokenValue = live?.config.tokenValueMinor ?? 100;
  const rows = await db
    .select({ customerId: loyaltyOrders.customerId, eligible: loyaltyOrders.eligibleMinor, tokens: loyaltyOrders.tokensIssued, pct: loyaltyOrders.multiplierPct })
    .from(loyaltyOrders)
    .where(and(eq(loyaltyOrders.organizationId, organizationId), isNull(loyaltyOrders.reversedAt), gte(loyaltyOrders.placedAt, x.startedAt), lt(loyaltyOrders.placedAt, until)))
    .orderBy(asc(loyaltyOrders.placedAt));
  const reds = await db
    .select({ customerId: loyaltyRedemptions.customerId })
    .from(loyaltyRedemptions)
    .where(and(eq(loyaltyRedemptions.organizationId, organizationId), inArray(loyaltyRedemptions.state, ["confirmed", "fulfilled"]), gte(loyaltyRedemptions.confirmedAt, x.startedAt), lt(loyaltyRedemptions.confirmedAt, until)));
  const empty = () => ({ guests: new Map<string, number>(), orders: 0, eligible: 0, tokens: 0, pct: 0, redemptions: 0 });
  const groups = { control: empty(), test: empty() };
  const groupOf = (c: string) => (inTestGroup(x.id, c, x.shareBp) ? groups.test : groups.control);
  for (const r of rows) {
    const g = groupOf(r.customerId);
    g.guests.set(r.customerId, (g.guests.get(r.customerId) ?? 0) + 1);
    g.orders++;
    g.eligible += r.eligible;
    g.tokens += r.tokens;
    g.pct += r.pct;
  }
  for (const r of reds) groupOf(r.customerId).redemptions++;
  const sum = (g: ReturnType<typeof empty>): GroupResult => {
    const guests = g.guests.size;
    const repeat = [...g.guests.values()].filter((n) => n > 1).length;
    return {
      guests,
      orders: g.orders,
      ordersPerGuest: guests ? Math.round((g.orders / guests) * 100) / 100 : 0,
      spendPerGuestMinor: guests ? Math.round(g.eligible / guests) : 0,
      repeatBp: guests ? Math.round((repeat * 10_000) / guests) : 0,
      tokensIssued: g.tokens,
      costBp: g.eligible ? Math.round((g.tokens * tokenValue * 10_000) / g.eligible) : 0,
      avgMultiplierPct: g.orders ? Math.round(g.pct / g.orders) : 100,
      redemptions: g.redemptions,
    };
  };
  return { experiment: x, from: x.startedAt.toISOString(), to: until.toISOString(), control: sum(groups.control), test: sum(groups.test) };
}
