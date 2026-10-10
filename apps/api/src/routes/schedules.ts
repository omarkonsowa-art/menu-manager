import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { isValidTimezone, PHONE, promotionProblems, scheduleProblems, type PromotionKind, type Schedule } from "@menu/core";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, brandTarget, can, demand, productTarget, type Principal, type Target } from "../auth/access";
import type { Capability } from "../auth/capabilities";
import { loadBranchMenus, toPromotionInput } from "../catalog";
import { newId } from "../ids";
import { syncPicker } from "../picker";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { branches, menus, branchMenus, promotions, products, categories, options, optionGroups } = schema;

const bad = (message: string) => new HTTPException(400, { message });
const notFound = (what: string) => new HTTPException(404, { message: `${what} not found` });

const isText = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const idList = (v: unknown, name: string): string[] => {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw bad(`${name} must be a list of ids`);
  return [...new Set(v as string[])];
};
const scheduleFrom = (v: unknown): Schedule | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "object" || Array.isArray(v)) throw bad("schedule must be an object with from, until and weekly");
  const { from, until, weekly } = v as Schedule;
  const s: Schedule = { ...(from ? { from } : {}), ...(until ? { until } : {}), ...(weekly?.length ? { weekly: weekly.map((w) => ({ days: Array.isArray(w.days) ? [...new Set(w.days)].sort((x, y) => x - y) : w.days, start: w.start, end: w.end })) } : {}) };
  const problems = scheduleProblems(s);
  if (problems.length) throw bad(problems.join(" "));
  return Object.keys(s).length ? s : null;
};

/**
 * Scheduled menus and promotions (PRD sections 4 and 5, permissions plan section 3).
 *
 * Both are drafts: nothing here changes what guests see until the branch is published, and
 * promotions go through the approval rules there. Menus are brand records run by each branch on its
 * own schedule; promotions are brand records aimed at chosen branches, and changing one needs
 * promotion.edit on every branch it touches.
 */
export function registerScheduleRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const assertInBrand = async (brandId: string, ids: { productIds?: string[]; categoryIds?: string[]; optionIds?: string[]; branchIds?: string[] }) => {
    const check = async (found: string[], wanted: string[], what: string) => {
      const missing = wanted.filter((id) => !found.includes(id));
      if (missing.length) throw notFound(`${what} ${missing.join(", ")}`);
    };
    if (ids.productIds?.length) await check((await db.select({ id: products.id }).from(products).where(and(eq(products.brandId, brandId), inArray(products.id, ids.productIds)))).map((r) => r.id), ids.productIds, "Product");
    if (ids.categoryIds?.length) await check((await db.select({ id: categories.id }).from(categories).where(and(eq(categories.brandId, brandId), inArray(categories.id, ids.categoryIds)))).map((r) => r.id), ids.categoryIds, "Section");
    if (ids.branchIds?.length) await check((await db.select({ id: branches.id }).from(branches).where(and(eq(branches.brandId, brandId), inArray(branches.id, ids.branchIds)))).map((r) => r.id), ids.branchIds, "Branch");
    if (ids.optionIds?.length) {
      const rows = await db
        .select({ id: options.id })
        .from(options)
        .innerJoin(optionGroups, eq(optionGroups.id, options.groupId))
        .innerJoin(products, eq(products.id, optionGroups.productId))
        .where(and(eq(products.brandId, brandId), inArray(options.id, ids.optionIds)));
      await check(rows.map((r) => r.id), ids.optionIds, "Option");
    }
  };

  /* ----- branch timezone ----- */

  app.patch("/branches/:branchId", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "branch.manage", t);
    const body = await c.req.json<{ timezone?: string; nameEn?: string; nameAr?: string; phone?: string | null; whatsapp?: string | null; wifiName?: string | null; wifiPassword?: string | null; hoursEn?: string | null; hoursAr?: string | null }>();
    if (body.timezone !== undefined && !(typeof body.timezone === "string" && isValidTimezone(body.timezone))) throw bad("timezone must be an IANA timezone such as Africa/Cairo");
    const set: Partial<typeof branches.$inferInsert> = Object.fromEntries((["timezone", "nameEn", "nameAr"] as const).filter((k) => isText(body[k])).map((k) => [k, body[k]!.trim()]));
    // Guest contact numbers: empty or null clears one. They reach guests with the next publish.
    for (const k of ["phone", "whatsapp"] as const) {
      const v = body[k];
      if (v === undefined) continue;
      if (v !== null && typeof v !== "string") throw bad(`${k} must be a phone number`);
      const n = v?.trim() || null;
      if (n && !PHONE.test(n)) throw bad(`${k} must be a phone number such as +20 100 123 4567`);
      set[k] = n;
    }
    // Guest Wi-Fi and opening hours, shown near the end of the menu: empty or null clears one. Also live with the next publish.
    const LIMITS = { wifiName: 64, wifiPassword: 64, hoursEn: 200, hoursAr: 200 } as const;
    for (const k of Object.keys(LIMITS) as (keyof typeof LIMITS)[]) {
      const v = body[k];
      if (v === undefined) continue;
      if (v !== null && typeof v !== "string") throw bad(`${k} must be text`);
      const n = v?.trim() || null;
      if (n && n.length > LIMITS[k]) throw bad(`${k} must be ${LIMITS[k]} characters or fewer`);
      set[k] = n;
    }
    if (!Object.keys(set).length) throw bad("Send timezone, nameEn, nameAr, phone, whatsapp, wifiName, wifiPassword, hoursEn or hoursAr");
    const [before] = await db.select().from(branches).where(eq(branches.id, t.branchId));
    await db.update(branches).set(set).where(eq(branches.id, t.branchId));
    await audit(db, { ...actorOf(p), action: "update", entity: "branch", entityId: t.branchId, before, after: set });
    if (set.nameEn || set.nameAr) await syncPicker(db, deps.store, t.brandId);
    return c.json({ ...before, ...set });
  });

  /* ----- brand menus ----- */

  app.get("/brands/:brandId/menus", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    const archived = c.req.query("archived") === "1";
    return c.json(await db.select().from(menus).where(and(eq(menus.brandId, t.brandId!), ...(archived ? [] : [isNull(menus.archivedAt)]))).orderBy(asc(menus.createdAt)));
  });

  app.post("/brands/:brandId/menus", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "menu.edit", t);
    const body = await c.req.json<{ nameEn?: string; nameAr?: string; categoryIds?: string[] }>();
    if (!isText(body.nameEn) && !isText(body.nameAr)) throw bad("Give the menu a name");
    const categoryIds = idList(body.categoryIds, "categoryIds");
    if (!categoryIds.length) throw bad("A menu needs at least one section");
    await assertInBrand(t.brandId!, { categoryIds });
    const row = { id: newId("mnu"), brandId: t.brandId!, nameEn: body.nameEn?.trim() ?? "", nameAr: body.nameAr?.trim() ?? "", categoryIds };
    await db.insert(menus).values(row);
    await audit(db, { ...actorOf(p), action: "create", entity: "menu", entityId: row.id, after: row });
    return c.json(row, 201);
  });

  const menuTarget = async (p: Principal, menuId: string) => {
    const [m] = await db.select().from(menus).where(eq(menus.id, menuId));
    if (!m) throw notFound("Menu");
    return { menu: m, t: await brandTarget(db, p, m.brandId) };
  };

  app.patch("/menus/:menuId", async (c) => {
    const p = merchant(c);
    const { menu, t } = await menuTarget(p, c.req.param("menuId"));
    demand(p, "menu.edit", t);
    const body = await c.req.json<{ nameEn?: string; nameAr?: string; categoryIds?: string[] }>();
    const set: Partial<typeof menus.$inferInsert> = {};
    if (typeof body.nameEn === "string") set.nameEn = body.nameEn.trim();
    if (typeof body.nameAr === "string") set.nameAr = body.nameAr.trim();
    if (body.categoryIds !== undefined) {
      set.categoryIds = idList(body.categoryIds, "categoryIds");
      if (!set.categoryIds.length) throw bad("A menu needs at least one section");
      await assertInBrand(menu.brandId, { categoryIds: set.categoryIds });
    }
    await db.update(menus).set({ ...set, updatedAt: new Date() }).where(eq(menus.id, menu.id));
    await audit(db, { ...actorOf(p), action: "update", entity: "menu", entityId: menu.id, before: menu, after: { ...set, brandId: menu.brandId } });
    return c.json({ ...menu, ...set });
  });

  /** Archiving takes the menu off every branch at their next publish. */
  app.post("/menus/:menuId/archive", async (c) => {
    const p = merchant(c);
    const { menu, t } = await menuTarget(p, c.req.param("menuId"));
    demand(p, "menu.edit", t);
    const archivedAt = new Date();
    await db.update(menus).set({ archivedAt }).where(eq(menus.id, menu.id));
    await audit(db, { ...actorOf(p), action: "archive", entity: "menu", entityId: menu.id, after: { brandId: menu.brandId, archivedAt } });
    return c.json({ ...menu, archivedAt });
  });

  /* ----- menus as a branch runs them ----- */

  app.get("/branches/:branchId/menus", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const [b] = await db.select({ timezone: branches.timezone }).from(branches).where(eq(branches.id, t.branchId));
    return c.json({ timezone: b!.timezone, menus: await loadBranchMenus(db, t.branchId) });
  });

  app.put("/branches/:branchId/menus/:menuId", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "menu.schedule", t);
    const menuId = c.req.param("menuId");
    const [m] = await db.select().from(menus).where(eq(menus.id, menuId));
    if (!m || m.brandId !== t.brandId || m.archivedAt) throw notFound("Menu");
    const body = await c.req.json<{ priority?: number; fallback?: boolean; schedule?: Schedule | null }>();
    if (body.priority !== undefined && !Number.isInteger(body.priority)) throw bad("priority must be a whole number");
    const where = and(eq(branchMenus.branchId, t.branchId), eq(branchMenus.menuId, menuId));
    const [before] = await db.select().from(branchMenus).where(where);
    const row = {
      branchId: t.branchId,
      menuId,
      priority: body.priority ?? before?.priority ?? 0,
      fallback: body.fallback ?? before?.fallback ?? false,
      schedule: "schedule" in body ? scheduleFrom(body.schedule) : ((before?.schedule as Schedule | null) ?? null),
      updatedAt: new Date(),
    };
    await db.insert(branchMenus).values(row).onConflictDoUpdate({ target: [branchMenus.branchId, branchMenus.menuId], set: row });
    await audit(db, { ...actorOf(p), action: before ? "update" : "create", entity: "branch_menu", entityId: `${t.branchId}/${menuId}`, before: before ?? null, after: row });
    return c.json(row);
  });

  app.delete("/branches/:branchId/menus/:menuId", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "menu.schedule", t);
    const menuId = c.req.param("menuId");
    const where = and(eq(branchMenus.branchId, t.branchId), eq(branchMenus.menuId, menuId));
    const [before] = await db.select().from(branchMenus).where(where);
    if (!before) throw notFound("Menu on this branch");
    await db.delete(branchMenus).where(where);
    await audit(db, { ...actorOf(p), action: "update", entity: "branch_menu", entityId: `${t.branchId}/${menuId}`, before, after: null });
    return c.json({ ok: true });
  });

  /* ----- dish hours ----- */

  /**
   * When a dish is offered: a date range and/or weekly hours, set once for the brand and read in
   * each branch's own timezone. It is master content, so it needs catalog.edit on the brand, and
   * each branch shows it from its next publish. null clears it (always on).
   */
  app.put("/products/:productId/schedule", async (c) => {
    const p = merchant(c);
    const productId = c.req.param("productId");
    const t = await productTarget(db, p, productId);
    demand(p, "catalog.edit", t);
    const body = await c.req.json<{ schedule?: Schedule | null }>();
    if (!("schedule" in body)) throw bad("Send schedule, or null for always");
    const schedule = scheduleFrom(body.schedule);
    const [before] = await db.select({ id: products.id, brandId: products.brandId, schedule: products.schedule }).from(products).where(eq(products.id, productId));
    if (!before) throw notFound("Product");
    await db.update(products).set({ schedule, updatedAt: new Date() }).where(eq(products.id, productId));
    await audit(db, { ...actorOf(p), action: "update", entity: "product", entityId: productId, before, after: { brandId: before.brandId, schedule } });
    return c.json({ id: productId, schedule });
  });

  /* ----- promotions ----- */

  type PromotionBody = Partial<{
    nameEn: string;
    nameAr: string;
    kind: PromotionKind;
    value: number;
    priority: number;
    schedule: Schedule | null;
    allowZeroPrice: boolean;
    allBranches: boolean;
    branchIds: string[];
    productIds: string[];
    categoryIds: string[];
    optionIds: string[];
  }>;

  /** promotion.edit on every branch the promotion touches (brand-wide ones need it on the brand). */
  const demandOnBranches = (p: Principal, t: Target, row: { allBranches: boolean; branchIds: string[]; allowZeroPrice: boolean }, caps: Capability[] = ["promotion.edit"]) => {
    if (row.allBranches) demand(p, caps, t);
    else for (const branchId of row.branchIds) demand(p, caps, { ...t, branchId });
    if (row.allowZeroPrice) demand(p, "promotion.zero_price", t);
  };

  const validated = async <R extends ReturnType<typeof fromBody>>(brandId: string, row: R) => {
    if (!row.nameEn && !row.nameAr) throw bad("Give the promotion a name");
    if (!["fixed_price", "percent_off", "amount_off"].includes(row.kind)) throw bad("kind must be fixed_price, percent_off or amount_off");
    const problems = promotionProblems({ kind: row.kind, value: row.value, priority: row.priority ?? 0 });
    if (problems.length) throw bad(problems.join(" "));
    if (!row.allBranches && !row.branchIds.length) throw bad("Choose the branches, or allBranches");
    if (!row.productIds.length && !row.categoryIds.length && !row.optionIds.length) throw bad("Choose the dishes, sections or options it applies to");
    await assertInBrand(brandId, { productIds: row.productIds, categoryIds: row.categoryIds, optionIds: row.optionIds, branchIds: row.branchIds });
    return row;
  };

  const fromBody = (b: PromotionBody, base?: typeof promotions.$inferSelect) => ({
    brandId: base?.brandId ?? "",
    nameEn: typeof b.nameEn === "string" ? b.nameEn.trim() : (base?.nameEn ?? ""),
    nameAr: typeof b.nameAr === "string" ? b.nameAr.trim() : (base?.nameAr ?? ""),
    kind: b.kind ?? base?.kind ?? ("" as PromotionKind),
    value: b.value ?? base?.value ?? NaN,
    priority: b.priority ?? base?.priority ?? 0,
    schedule: "schedule" in b ? scheduleFrom(b.schedule) : ((base?.schedule as Schedule | null) ?? null),
    allowZeroPrice: b.allowZeroPrice ?? base?.allowZeroPrice ?? false,
    allBranches: b.allBranches ?? base?.allBranches ?? false,
    branchIds: b.branchIds !== undefined ? idList(b.branchIds, "branchIds") : (base?.branchIds ?? []),
    productIds: b.productIds !== undefined ? idList(b.productIds, "productIds") : (base?.productIds ?? []),
    categoryIds: b.categoryIds !== undefined ? idList(b.categoryIds, "categoryIds") : (base?.categoryIds ?? []),
    optionIds: b.optionIds !== undefined ? idList(b.optionIds, "optionIds") : (base?.optionIds ?? []),
  });

  /** Everyone who can see the brand's catalog can see its promotions. ?branchId= narrows to one branch, ?archived=1 includes ended ones. */
  app.get("/brands/:brandId/promotions", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    const branchId = c.req.query("branchId");
    demand(p, "catalog.view", branchId ? await branchTarget(db, p, branchId) : t);
    const archived = c.req.query("archived") === "1";
    const rows = await db.select().from(promotions).where(and(eq(promotions.brandId, t.brandId!), ...(archived ? [] : [isNull(promotions.archivedAt)]))).orderBy(asc(promotions.createdAt));
    return c.json(rows.filter((r) => !branchId || r.allBranches || r.branchIds.includes(branchId)));
  });

  app.post("/brands/:brandId/promotions", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    const row = { ...(await validated(t.brandId!, fromBody(await c.req.json<PromotionBody>()))), brandId: t.brandId! };
    demandOnBranches(p, t, row);
    const full = { ...row, id: newId("prm"), createdBy: p.user.id };
    await db.insert(promotions).values(full);
    await audit(db, { ...actorOf(p), action: "create", entity: "promotion", entityId: full.id, after: full });
    return c.json(full, 201);
  });

  const promotionTarget = async (p: Principal, id: string) => {
    const [row] = await db.select().from(promotions).where(eq(promotions.id, id));
    if (!row) throw notFound("Promotion");
    return { row, t: await brandTarget(db, p, row.brandId) };
  };

  app.get("/promotions/:id", async (c) => {
    const p = merchant(c);
    const { row, t } = await promotionTarget(p, c.req.param("id"));
    if (!can(p, "catalog.view", t) && !row.branchIds.some((branchId) => can(p, "catalog.view", { ...t, branchId }))) demand(p, "catalog.view", t);
    return c.json({ ...row, input: toPromotionInput(row) });
  });

  /** Editing any approved field (targets, amount, priority, schedule) means the branches need approval again. */
  app.patch("/promotions/:id", async (c) => {
    const p = merchant(c);
    const { row: before, t } = await promotionTarget(p, c.req.param("id"));
    if (before.archivedAt) throw bad("This promotion has ended. Create a new one.");
    demandOnBranches(p, t, before);
    const after = await validated(before.brandId, fromBody(await c.req.json<PromotionBody>(), before));
    demandOnBranches(p, t, after);
    await db.update(promotions).set({ ...after, updatedAt: new Date() }).where(eq(promotions.id, before.id));
    await audit(db, { ...actorOf(p), action: "update", entity: "promotion", entityId: before.id, before, after });
    return c.json({ ...before, ...after });
  });

  /** Ends the promotion: each branch drops it at its next publish. */
  app.post("/promotions/:id/archive", async (c) => {
    const p = merchant(c);
    const { row, t } = await promotionTarget(p, c.req.param("id"));
    demandOnBranches(p, t, { ...row, allowZeroPrice: false });
    const archivedAt = new Date();
    await db.update(promotions).set({ archivedAt }).where(eq(promotions.id, row.id));
    await audit(db, { ...actorOf(p), action: "archive", entity: "promotion", entityId: row.id, after: { brandId: row.brandId, archivedAt } });
    return c.json({ ...row, archivedAt });
  });
}
