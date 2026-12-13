import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { and, eq } from "drizzle-orm";
import { DEFAULT_CONFIG, type LoyaltyConfig } from "@crumb/loyalty";
import { schema } from "@menu/db";
import { activeModules } from "../accounts";
import { audit } from "../audit";
import { canAnywhere } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { activeConfig, configHistory, loyaltySummary, saveConfig } from "../loyalty";
import { ADJUST_REASONS, adjustMember, cancelRedemption, confirmRedemption, createReward, fulfillRedemption, listRewards, redemptionByCode, rewardInput, settleWallet, updateReward, type AdjustReason } from "../loyalty-rewards";
import { achievementInput, addStarterAchievements, createAchievement, listAchievements, updateAchievement } from "../loyalty-achievements";
import { challengeInput, createChallenge, listChallenges, updateChallenge } from "../loyalty-challenges";
import { simulateConfig } from "../loyalty-simulate";
import { loyaltyAnalytics } from "../loyalty-analytics";
import { createExperiment, endExperiment, experimentResults, listExperiments, startExperiment, updateExperiment } from "../loyalty-experiments";
import type { Db } from "@menu/db";

const { coreCustomers } = schema;

/**
 * Crumb Loyalty for staff (needs the loyalty module switched on):
 *   GET /loyalty/config            loyalty.manage → { current, defaults, history }
 *   PUT /loyalty/config            loyalty.manage { enabled, config?, note? } → a new version
 *   GET /loyalty/analytics?days=   loyalty.manage → reach, what was given and spent, wallet liability (7, 30, 90 or 365 days)
 *   POST /loyalty/simulate         loyalty.manage { config, days? } → what the draft and the live settings give on real orders (nothing saved)
 *   GET /customers/:id/loyalty     customers.view → the guest's summary (same shape as the app's)
 *   GET/POST /loyalty/rewards, PUT /loyalty/rewards/:id               loyalty.manage → the marketplace
 *   GET /loyalty/redemptions/by-code/:code, POST /loyalty/redemptions/:id/{confirm,fulfill,cancel}
 *                                  loyalty.redeem → rewards at the till
 *   POST /customers/:id/loyalty/adjustments  loyalty.adjust { tokens, xp, reason, note }
 *   GET/POST /loyalty/achievements, PUT /loyalty/achievements/:id, POST /loyalty/achievements/starter
 *   GET/POST /loyalty/challenges, PUT /loyalty/challenges/:id
 *                                  loyalty.manage → achievements (the starter set lands as drafts)
 *   GET/POST /loyalty/experiments, PUT /loyalty/experiments/:id, POST …/:id/start, POST …/:id/end,
 *   GET …/:id/results              loyalty.manage → A/B tests of earning settings
 * Saving never edits an earlier version: orders keep the version they were processed under.
 */
export function registerLoyaltyRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const orgWithLoyalty = async (orgId: string) => {
    if (!(await activeModules(db, orgId)).includes("loyalty")) throw new HTTPException(404, { message: "Crumb Loyalty isn't switched on for this organization" });
    return orgId;
  };

  app.get("/loyalty/config", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const current = await activeConfig(db, orgId);
    return c.json({ current, defaults: DEFAULT_CONFIG, history: await configHistory(db, orgId) });
  });

  app.put("/loyalty/config", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    if (typeof body.enabled !== "boolean") throw new HTTPException(400, { message: "Say whether the program is on (enabled: true or false)" });
    if (body.note !== undefined && body.note !== null && (typeof body.note !== "string" || body.note.length > 500)) throw new HTTPException(400, { message: "A note is text up to 500 characters" });
    if (body.config !== undefined && (!body.config || typeof body.config !== "object" || Array.isArray(body.config))) throw new HTTPException(400, { message: "The loyalty settings aren't in the right shape" });
    const before = await activeConfig(db, orgId);
    const config = (body.config as LoyaltyConfig | undefined) ?? before?.config ?? DEFAULT_CONFIG;
    try {
      const saved = await saveConfig(db, orgId, { enabled: body.enabled, config, note: (body.note as string | null | undefined) ?? null }, { kind: "user", id: p.user.id });
      await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_config", entityId: `${orgId}:${saved.version}`, before, after: saved });
      return c.json({ current: saved });
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500) throw new HTTPException(status as ContentfulStatusCode, { message: (err as Error).message });
      throw err;
    }
  });

  app.get("/customers/:id/loyalty", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "customers.view")) throw new HTTPException(403, { message: "You don't have permission for this (customers.view)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const [customer] = await db
      .select({ id: coreCustomers.id })
      .from(coreCustomers)
      .where(and(eq(coreCustomers.id, c.req.param("id")), eq(coreCustomers.organizationId, orgId)));
    if (!customer) throw new HTTPException(404, { message: "Customer not found" });
    await db.transaction((tx) => settleWallet(tx as unknown as Db, orgId, customer.id));
    return c.json(await loyaltySummary(db, orgId, customer.id));
  });

  /** Runs fn in one transaction, so the member row lock holds until it commits. Maps engine errors to HTTP. */
  const inTx = async <T>(fn: (tx: Db) => Promise<T>): Promise<T> => {
    try {
      return await db.transaction((tx) => fn(tx as unknown as Db));
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500) throw new HTTPException(status as ContentfulStatusCode, { message: (err as Error).message });
      throw err;
    }
  };
  const body = async (c: Ctx) => {
    const b = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!b || typeof b !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    return b;
  };
  const need = async (c: Ctx, capability: "loyalty.manage" | "loyalty.redeem" | "loyalty.adjust") => {
    const p = merchant(c);
    if (!canAnywhere(p, capability)) throw new HTTPException(403, { message: `You don't have permission for this (${capability})` });
    return { p, orgId: await orgWithLoyalty(p.user.organizationId!) };
  };

  app.get("/loyalty/analytics", async (c) => {
    const { orgId } = await need(c, "loyalty.manage");
    try {
      return c.json(await loyaltyAnalytics(db, orgId, Number(c.req.query("days") ?? 30)));
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500) throw new HTTPException(status as ContentfulStatusCode, { message: (err as Error).message });
      throw err;
    }
  });

  app.post("/loyalty/simulate", async (c) => {
    const { orgId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const days = b.days === undefined ? 365 : b.days;
    try {
      return c.json(await simulateConfig(db, orgId, b.config, days as number));
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500) throw new HTTPException(status as ContentfulStatusCode, { message: (err as Error).message });
      throw err;
    }
  });

  app.get("/loyalty/rewards", async (c) => {
    const { orgId } = await need(c, "loyalty.manage");
    return c.json({ rewards: await listRewards(db, orgId) });
  });

  app.post("/loyalty/rewards", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const input = await inTx(async () => rewardInput(await body(c)));
    const row = await createReward(db, orgId, input);
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_reward", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/rewards/:id", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const { before, after } = await inTx((tx) => updateReward(tx, orgId, c.req.param("id"), rewardInput(b)));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_reward", entityId: after.id, before, after });
    return c.json(after);
  });

  app.get("/loyalty/redemptions/by-code/:code", async (c) => {
    const { orgId } = await need(c, "loyalty.redeem");
    const r = await inTx((tx) => redemptionByCode(tx, orgId, c.req.param("code")));
    const [who] = await db.select({ name: coreCustomers.name, phone: coreCustomers.phone }).from(coreCustomers).where(eq(coreCustomers.id, r.customerId));
    return c.json({ redemption: r, customer: who ?? null });
  });

  app.post("/loyalty/redemptions/:id/confirm", async (c) => {
    const { p, orgId } = await need(c, "loyalty.redeem");
    const b: Record<string, unknown> = (await c.req.json<Record<string, unknown>>().catch(() => null)) ?? {};
    const orderId = typeof b.orderId === "string" ? b.orderId : null;
    const r = await inTx((tx) => confirmRedemption(tx, orgId, c.req.param("id"), { orderId }, new Date(), { kind: "user", id: p.user.id }));
    if (r.state === "expired") throw new HTTPException(409, { message: "This reward was held too long and went back to the guest's wallet" });
    return c.json({ redemption: r });
  });

  app.post("/loyalty/redemptions/:id/fulfill", async (c) => {
    const { orgId } = await need(c, "loyalty.redeem");
    return c.json({ redemption: await inTx((tx) => fulfillRedemption(tx, orgId, c.req.param("id"))) });
  });

  app.post("/loyalty/redemptions/:id/cancel", async (c) => {
    const { p, orgId } = await need(c, "loyalty.redeem");
    const b: Record<string, unknown> = (await c.req.json<Record<string, unknown>>().catch(() => null)) ?? {};
    const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 200) : undefined;
    const r = await inTx((tx) => cancelRedemption(tx, orgId, c.req.param("id"), { reverse: b.reverse === true, reason }, new Date(), { kind: "user", id: p.user.id }));
    await audit(db, { ...actorOf(p), action: r.state === "reversed" ? "reverse" : "cancel", entity: "loyalty_redemption", entityId: r.id, after: { state: r.state, tokens: r.tokens, reason } });
    return c.json({ redemption: r });
  });

  app.post("/customers/:id/loyalty/adjustments", async (c) => {
    const { p, orgId } = await need(c, "loyalty.adjust");
    const b = await body(c);
    const [customer] = await db.select({ id: coreCustomers.id }).from(coreCustomers).where(and(eq(coreCustomers.id, c.req.param("id")), eq(coreCustomers.organizationId, orgId)));
    if (!customer) throw new HTTPException(404, { message: "Customer not found" });
    const input = {
      tokens: typeof b.tokens === "number" ? b.tokens : 0,
      xp: typeof b.xp === "number" ? b.xp : 0,
      reason: (ADJUST_REASONS as readonly string[]).includes(b.reason as string) ? (b.reason as AdjustReason) : ("" as AdjustReason),
      note: typeof b.note === "string" ? b.note : "",
    };
    await inTx((tx) => adjustMember(tx, orgId, customer.id, input, { kind: "user", id: p.user.id }));
    await audit(db, { ...actorOf(p), action: "adjust", entity: "loyalty_member", entityId: customer.id, after: input });
    return c.json(await loyaltySummary(db, orgId, customer.id));
  });

  app.get("/loyalty/achievements", async (c) => {
    const { orgId } = await need(c, "loyalty.manage");
    return c.json({ achievements: await listAchievements(db, orgId) });
  });

  app.post("/loyalty/achievements", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const input = await inTx(async () => achievementInput(await body(c)));
    const row = await createAchievement(db, orgId, input);
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_achievement", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/achievements/:id", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const { before, after } = await inTx((tx) => updateAchievement(tx, orgId, c.req.param("id"), achievementInput(b)));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_achievement", entityId: after.id, before, after });
    return c.json(after);
  });

  app.post("/loyalty/achievements/starter", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const added = await inTx((tx) => addStarterAchievements(tx, orgId));
    if (added.length) await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_achievement", entityId: "starter", after: { added: added.map((a) => a.id) } });
    return c.json({ added: added.length, achievements: await listAchievements(db, orgId) });
  });

  app.get("/loyalty/challenges", async (c) => {
    const { orgId } = await need(c, "loyalty.manage");
    return c.json({ challenges: await listChallenges(db, orgId) });
  });

  app.post("/loyalty/challenges", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const input = await challengeInput(db, orgId, await body(c));
    const row = await createChallenge(db, orgId, input);
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_challenge", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/challenges/:id", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const input = await challengeInput(db, orgId, await body(c));
    const { before, after } = await inTx((tx) => updateChallenge(tx, orgId, c.req.param("id"), input));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_challenge", entityId: after.id, before, after });
    return c.json(after);
  });

  app.get("/loyalty/experiments", async (c) => {
    const { orgId } = await need(c, "loyalty.manage");
    return c.json({ experiments: await listExperiments(db, orgId) });
  });

  app.post("/loyalty/experiments", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const row = await inTx((tx) => createExperiment(tx, orgId, b));
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_experiment", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/experiments/:id", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const row = await inTx((tx) => updateExperiment(tx, orgId, c.req.param("id"), b));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_experiment", entityId: row.id, after: row });
    return c.json(row);
  });

  app.post("/loyalty/experiments/:id/start", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const row = await inTx((tx) => startExperiment(tx, orgId, c.req.param("id"), { kind: "user", id: p.user.id }));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_experiment", entityId: row.id, after: row });
    return c.json(row);
  });

  app.post("/loyalty/experiments/:id/end", async (c) => {
    const { p, orgId } = await need(c, "loyalty.manage");
    const row = await inTx((tx) => endExperiment(tx, orgId, c.req.param("id")));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_experiment", entityId: row.id, after: row });
    return c.json(row);
  });

  app.get("/loyalty/experiments/:id/results", async (c) => {
    const { orgId } = await need(c, "loyalty.manage");
    return c.json(await inTx((tx) => experimentResults(tx, orgId, c.req.param("id"))));
  });
}
