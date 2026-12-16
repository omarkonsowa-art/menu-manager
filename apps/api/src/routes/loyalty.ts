import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { DEFAULT_CONFIG, type LoyaltyConfig } from "@crumb/loyalty";
import { schema } from "@menu/db";
import { activeModules } from "../accounts";
import { audit } from "../audit";
import { canAnywhere } from "../auth/access";
import { actorOf, merchant, type ApiDeps, type AppEnv, type Ctx } from "../env";
import { activeConfig, configHistory, loyaltySummary, saveConfig } from "../loyalty";
import { orgPrograms } from "../loyalty-programs";
import { ADJUST_REASONS, adjustMember, cancelRedemption, confirmRedemption, createReward, fulfillRedemption, listRewards, redemptionByCode, rewardInput, settleWallet, updateReward, type AdjustReason } from "../loyalty-rewards";
import { achievementInput, addStarterAchievements, createAchievement, listAchievements, updateAchievement } from "../loyalty-achievements";
import { addStarterStamps, createStamp, listStamps, stampInput, updateStamp } from "../loyalty-stamps";
import { challengeInput, createChallenge, listChallenges, updateChallenge } from "../loyalty-challenges";
import { simulateConfig } from "../loyalty-simulate";
import { loyaltyAnalytics } from "../loyalty-analytics";
import { createExperiment, endExperiment, experimentResults, listExperiments, startExperiment, updateExperiment } from "../loyalty-experiments";
import type { Db } from "@menu/db";

const { branches, brands, coreCustomers, loyaltyRedemptions } = schema;

/**
 * Crumb Loyalty for staff (needs the loyalty module switched on). Each brand has its own program
 * (loyalty-programs.ts): every route below works on ?program=, or the program of ?brand= or ?branch=,
 * else the first brand's. The till routes find a reward in any of the organization's programs.
 *   GET /loyalty/programs          loyalty.manage or loyalty.redeem → each program with its brands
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
 *   GET/POST /loyalty/stamps, PUT /loyalty/stamps/:id, POST /loyalty/stamps/starter
 *                                  loyalty.manage → the stamp passport's series (starter = the Alexandria four)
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

  /**
   * The loyalty program a staff request is about: ?program=, else the program of ?brand= or of
   * ?branch=, else the organization's first brand's. Each brand has its own program.
   */
  const programOf = async (c: Ctx, orgId: string) => {
    const list = await orgPrograms(db, orgId);
    const q = (k: string) => c.req.query(k) || null;
    const asked = q("program");
    const brand = q("brand") ?? (q("branch") ? (await db.select({ brandId: branches.brandId }).from(branches).where(eq(branches.id, q("branch")!)))[0]?.brandId : null);
    const found = asked ? list.find((x) => x.id === asked) : brand ? list.find((x) => x.brandIds.includes(brand)) : list[0];
    if (!found) throw new HTTPException(404, { message: asked || brand ? "Loyalty program not found" : "Add a brand before setting up loyalty" });
    return found.id;
  };

  /** Each brand's loyalty program (a program can hold several brands later, when brands are combined). */
  app.get("/loyalty/programs", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage") && !canAnywhere(p, "loyalty.redeem")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const list = await orgPrograms(db, orgId);
    const named = await db.select({ id: brands.id, nameEn: brands.nameEn, nameAr: brands.nameAr }).from(brands).where(eq(brands.organizationId, orgId)).orderBy(asc(brands.createdAt));
    const byId = new Map(named.map((b) => [b.id, b]));
    return c.json({ programs: list.map((x) => ({ id: x.id, name: x.name, brands: x.brandIds.map((id) => byId.get(id)).filter(Boolean) })) });
  });

  app.get("/loyalty/config", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const programId = await programOf(c, orgId);
    const current = await activeConfig(db, programId);
    return c.json({ program: programId, current, defaults: DEFAULT_CONFIG, history: await configHistory(db, programId) });
  });

  app.put("/loyalty/config", async (c) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.manage")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.manage)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    const programId = await programOf(c, orgId);
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object") throw new HTTPException(400, { message: "Send a JSON body" });
    if (typeof body.enabled !== "boolean") throw new HTTPException(400, { message: "Say whether the program is on (enabled: true or false)" });
    if (body.note !== undefined && body.note !== null && (typeof body.note !== "string" || body.note.length > 500)) throw new HTTPException(400, { message: "A note is text up to 500 characters" });
    if (body.config !== undefined && (!body.config || typeof body.config !== "object" || Array.isArray(body.config))) throw new HTTPException(400, { message: "The loyalty settings aren't in the right shape" });
    const before = await activeConfig(db, programId);
    const config = (body.config as LoyaltyConfig | undefined) ?? before?.config ?? DEFAULT_CONFIG;
    try {
      const saved = await saveConfig(db, programId, { enabled: body.enabled, config, note: (body.note as string | null | undefined) ?? null }, { kind: "user", id: p.user.id });
      await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_config", entityId: `${programId}:${saved.version}`, before, after: saved });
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
    const programId = await programOf(c, orgId);
    const [customer] = await db
      .select({ id: coreCustomers.id })
      .from(coreCustomers)
      .where(and(eq(coreCustomers.id, c.req.param("id")), eq(coreCustomers.organizationId, orgId)));
    if (!customer) throw new HTTPException(404, { message: "Customer not found" });
    await db.transaction((tx) => settleWallet(tx as unknown as Db, programId, customer.id));
    return c.json(await loyaltySummary(db, programId, customer.id));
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
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    return { p, orgId, programId: await programOf(c, orgId) };
  };

  app.get("/loyalty/analytics", async (c) => {
    const { programId } = await need(c, "loyalty.manage");
    try {
      return c.json(await loyaltyAnalytics(db, programId, Number(c.req.query("days") ?? 30)));
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500) throw new HTTPException(status as ContentfulStatusCode, { message: (err as Error).message });
      throw err;
    }
  });

  app.post("/loyalty/simulate", async (c) => {
    const { programId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const days = b.days === undefined ? 365 : b.days;
    try {
      return c.json(await simulateConfig(db, programId, b.config, days as number));
    } catch (err) {
      const status = (err as { status?: number }).status;
      if (status && status >= 400 && status < 500) throw new HTTPException(status as ContentfulStatusCode, { message: (err as Error).message });
      throw err;
    }
  });

  app.get("/loyalty/rewards", async (c) => {
    const { programId } = await need(c, "loyalty.manage");
    return c.json({ rewards: await listRewards(db, programId) });
  });

  app.post("/loyalty/rewards", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const input = await inTx(async () => rewardInput(await body(c)));
    const row = await createReward(db, programId, input);
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_reward", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/rewards/:id", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const { before, after } = await inTx((tx) => updateReward(tx, programId, c.req.param("id"), rewardInput(b)));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_reward", entityId: after.id, before, after });
    return c.json(after);
  });

  /**
   * The till works across the organization's brands: without ?program, ?brand or ?branch, a reward
   * is found by its code or id in any of the organization's programs.
   */
  const tillProgram = async (c: Ctx, orgId: string, by: { code?: string; id?: string }) => {
    if (c.req.query("program") || c.req.query("brand") || c.req.query("branch")) return programOf(c, orgId);
    const ids = (await orgPrograms(db, orgId)).map((x) => x.id);
    if (!ids.length) return programOf(c, orgId);
    const match = by.code ? eq(loyaltyRedemptions.code, by.code.trim().toUpperCase()) : eq(loyaltyRedemptions.id, by.id ?? "");
    const [r] = await db.select({ programId: loyaltyRedemptions.programId }).from(loyaltyRedemptions).where(and(match, inArray(loyaltyRedemptions.programId, ids))).orderBy(desc(loyaltyRedemptions.createdAt)).limit(1);
    return r?.programId ?? ids[0]!;
  };
  const till = async (c: Ctx, by: { code?: string; id?: string }) => {
    const p = merchant(c);
    if (!canAnywhere(p, "loyalty.redeem")) throw new HTTPException(403, { message: "You don't have permission for this (loyalty.redeem)" });
    const orgId = await orgWithLoyalty(p.user.organizationId!);
    return { p, programId: await tillProgram(c, orgId, by) };
  };

  app.get("/loyalty/redemptions/by-code/:code", async (c) => {
    const { programId } = await till(c, { code: c.req.param("code") });
    const r = await inTx((tx) => redemptionByCode(tx, programId, c.req.param("code")));
    const [who] = await db.select({ name: coreCustomers.name, phone: coreCustomers.phone }).from(coreCustomers).where(eq(coreCustomers.id, r.customerId));
    return c.json({ redemption: r, customer: who ?? null });
  });

  app.post("/loyalty/redemptions/:id/confirm", async (c) => {
    const { p, programId } = await till(c, { id: c.req.param("id") });
    const b: Record<string, unknown> = (await c.req.json<Record<string, unknown>>().catch(() => null)) ?? {};
    const orderId = typeof b.orderId === "string" ? b.orderId : null;
    const r = await inTx((tx) => confirmRedemption(tx, programId, c.req.param("id"), { orderId }, new Date(), { kind: "user", id: p.user.id }));
    if (r.state === "expired") throw new HTTPException(409, { message: "This reward was held too long and went back to the guest's wallet" });
    return c.json({ redemption: r });
  });

  app.post("/loyalty/redemptions/:id/fulfill", async (c) => {
    const { programId } = await till(c, { id: c.req.param("id") });
    return c.json({ redemption: await inTx((tx) => fulfillRedemption(tx, programId, c.req.param("id"))) });
  });

  app.post("/loyalty/redemptions/:id/cancel", async (c) => {
    const { p, programId } = await till(c, { id: c.req.param("id") });
    const b: Record<string, unknown> = (await c.req.json<Record<string, unknown>>().catch(() => null)) ?? {};
    const reason = typeof b.reason === "string" && b.reason.trim() ? b.reason.trim().slice(0, 200) : undefined;
    const r = await inTx((tx) => cancelRedemption(tx, programId, c.req.param("id"), { reverse: b.reverse === true, reason }, new Date(), { kind: "user", id: p.user.id }));
    await audit(db, { ...actorOf(p), action: r.state === "reversed" ? "reverse" : "cancel", entity: "loyalty_redemption", entityId: r.id, after: { state: r.state, tokens: r.tokens, reason } });
    return c.json({ redemption: r });
  });

  app.post("/customers/:id/loyalty/adjustments", async (c) => {
    const { p, orgId, programId } = await need(c, "loyalty.adjust");
    const b = await body(c);
    const [customer] = await db.select({ id: coreCustomers.id }).from(coreCustomers).where(and(eq(coreCustomers.id, c.req.param("id")), eq(coreCustomers.organizationId, orgId)));
    if (!customer) throw new HTTPException(404, { message: "Customer not found" });
    const input = {
      tokens: typeof b.tokens === "number" ? b.tokens : 0,
      xp: typeof b.xp === "number" ? b.xp : 0,
      reason: (ADJUST_REASONS as readonly string[]).includes(b.reason as string) ? (b.reason as AdjustReason) : ("" as AdjustReason),
      note: typeof b.note === "string" ? b.note : "",
    };
    await inTx((tx) => adjustMember(tx, programId, customer.id, input, { kind: "user", id: p.user.id }));
    await audit(db, { ...actorOf(p), action: "adjust", entity: "loyalty_member", entityId: customer.id, after: input });
    return c.json(await loyaltySummary(db, programId, customer.id));
  });

  app.get("/loyalty/achievements", async (c) => {
    const { programId } = await need(c, "loyalty.manage");
    return c.json({ achievements: await listAchievements(db, programId) });
  });

  app.post("/loyalty/achievements", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const input = await inTx(async () => achievementInput(await body(c)));
    const row = await createAchievement(db, programId, input);
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_achievement", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/achievements/:id", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const { before, after } = await inTx((tx) => updateAchievement(tx, programId, c.req.param("id"), achievementInput(b)));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_achievement", entityId: after.id, before, after });
    return c.json(after);
  });

  app.post("/loyalty/achievements/starter", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const added = await inTx((tx) => addStarterAchievements(tx, programId));
    if (added.length) await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_achievement", entityId: "starter", after: { added: added.map((a) => a.id) } });
    return c.json({ added: added.length, achievements: await listAchievements(db, programId) });
  });

  app.get("/loyalty/stamps", async (c) => {
    const { programId } = await need(c, "loyalty.manage");
    return c.json({ stamps: await listStamps(db, programId) });
  });

  app.post("/loyalty/stamps", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const input = await inTx(async () => stampInput(await body(c)));
    const row = await createStamp(db, programId, input);
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_stamp", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/stamps/:id", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const { before, after } = await inTx((tx) => updateStamp(tx, programId, c.req.param("id"), stampInput(b)));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_stamp", entityId: after.id, before, after });
    return c.json(after);
  });

  app.post("/loyalty/stamps/starter", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const added = await inTx((tx) => addStarterStamps(tx, programId));
    if (added.length) await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_stamp", entityId: "starter", after: { added: added.map((a) => a.id) } });
    return c.json({ added: added.length, stamps: await listStamps(db, programId) });
  });

  app.get("/loyalty/challenges", async (c) => {
    const { programId } = await need(c, "loyalty.manage");
    return c.json({ challenges: await listChallenges(db, programId) });
  });

  app.post("/loyalty/challenges", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const input = await challengeInput(db, programId, await body(c));
    const row = await createChallenge(db, programId, input);
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_challenge", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/challenges/:id", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const input = await challengeInput(db, programId, await body(c));
    const { before, after } = await inTx((tx) => updateChallenge(tx, programId, c.req.param("id"), input));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_challenge", entityId: after.id, before, after });
    return c.json(after);
  });

  app.get("/loyalty/experiments", async (c) => {
    const { programId } = await need(c, "loyalty.manage");
    return c.json({ experiments: await listExperiments(db, programId) });
  });

  app.post("/loyalty/experiments", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const row = await inTx((tx) => createExperiment(tx, programId, b));
    await audit(db, { ...actorOf(p), action: "create", entity: "loyalty_experiment", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  app.put("/loyalty/experiments/:id", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const b = await body(c);
    const row = await inTx((tx) => updateExperiment(tx, programId, c.req.param("id"), b));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_experiment", entityId: row.id, after: row });
    return c.json(row);
  });

  app.post("/loyalty/experiments/:id/start", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const row = await inTx((tx) => startExperiment(tx, programId, c.req.param("id"), { kind: "user", id: p.user.id }));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_experiment", entityId: row.id, after: row });
    return c.json(row);
  });

  app.post("/loyalty/experiments/:id/end", async (c) => {
    const { p, programId } = await need(c, "loyalty.manage");
    const row = await inTx((tx) => endExperiment(tx, programId, c.req.param("id")));
    await audit(db, { ...actorOf(p), action: "update", entity: "loyalty_experiment", entityId: row.id, after: row });
    return c.json(row);
  });

  app.get("/loyalty/experiments/:id/results", async (c) => {
    const { programId } = await need(c, "loyalty.manage");
    return c.json(await inTx((tx) => experimentResults(tx, programId, c.req.param("id"))));
  });
}
