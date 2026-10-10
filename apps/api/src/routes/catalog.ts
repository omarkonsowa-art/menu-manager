import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, eq, gt, inArray, isNull, max, sql } from "drizzle-orm";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { brandTarget, demand, productTarget, type Principal } from "../auth/access";
import { loadCatalogRows } from "../catalog";
import { newId } from "../ids";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { brands, products, categories, placements } = schema;

const bad = (message: string) => new HTTPException(400, { message });
const notFound = (what: string) => new HTTPException(404, { message: `${what} not found` });

const text = (v: unknown, name: string): string => {
  if (v === undefined || v === null) return "";
  if (typeof v !== "string") throw bad(`${name} must be text`);
  return v.trim();
};
/** SKU and POS reference: short internal codes, or null to clear. */
export const internalRef = (v: unknown, name: string): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== "string" || v.trim().length > 64) throw bad(`${name} must be text of at most 64 characters, or null`);
  return v.trim() || null;
};
const idList = (v: unknown, name: string): string[] => {
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw bad(`${name} must be a list of ids`);
  if (new Set(v).size !== v.length) throw bad(`${name} lists the same id twice`);
  return v as string[];
};

/**
 * Editing the master catalog by hand (PRD sections 3 and 4): new dishes, sections, placements and
 * their order, and archiving instead of deleting. Everything here is draft; branches show it on
 * their next publish, through the approval rules there.
 *
 * Capabilities follow the change categories: names, descriptions and sections are catalog.edit,
 * prices price.edit, and where dishes sit and in what order menu.edit. Edits are logged on the
 * product, or on the brand for section changes, so the people who made them count as authors when
 * a branch asks for approval.
 */
export function registerCatalogRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db } = deps;

  const categoryTarget = async (p: Principal, id: string) => {
    const [row] = await db
      .select({ category: categories, orgId: brands.organizationId })
      .from(categories)
      .innerJoin(brands, eq(brands.id, categories.brandId))
      .where(eq(categories.id, id));
    if (!row || row.orgId !== p.user.organizationId) throw notFound("Section");
    return { t: { orgId: row.orgId, brandId: row.category.brandId }, category: row.category };
  };
  const logSection = (p: Principal, brandId: string, after: Record<string, unknown>, before?: unknown) =>
    audit(db, { ...actorOf(p), action: "update", entity: "brand", entityId: brandId, before, after });
  const nextSort = async (categoryId: string) =>
    ((await db.select({ m: max(placements.sort) }).from(placements).where(eq(placements.categoryId, categoryId)))[0]?.m ?? -1) + 1;
  const assertSections = async (brandId: string, ids: string[]) => {
    if (!ids.length) return;
    const found = new Set((await db.select({ id: categories.id }).from(categories).where(and(eq(categories.brandId, brandId), inArray(categories.id, ids)))).map((r) => r.id));
    const missing = ids.filter((id) => !found.has(id));
    if (missing.length) throw notFound(`Section ${missing.join(", ")}`);
  };

  /** The whole catalog for the editor: archived dishes and sections, SKU and POS references included. */
  app.get("/brands/:brandId/catalog/editor", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    return c.json(await loadCatalogRows(db, t.brandId!));
  });

  /* ----- dishes ----- */

  /** New dish: { nameEn, nameAr, descriptionEn?, descriptionAr?, price?, sku?, posRef?, categoryIds? }. */
  app.post("/brands/:brandId/products", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    const body = await c.req.json<Record<string, unknown>>();
    const price = body.price ?? null;
    if (price !== null && !(typeof price === "number" && Number.isInteger(price) && price >= 0)) throw bad("price must be a whole number of piastres, or null");
    const categoryIds = body.categoryIds === undefined ? [] : idList(body.categoryIds, "categoryIds");
    demand(p, ["catalog.edit", ...(price !== null ? (["price.edit"] as const) : []), ...(categoryIds.length ? (["menu.edit"] as const) : [])], t);
    const row = {
      id: newId("prd"),
      brandId: t.brandId!,
      nameEn: text(body.nameEn, "nameEn"),
      nameAr: text(body.nameAr, "nameAr"),
      descriptionEn: text(body.descriptionEn, "descriptionEn"),
      descriptionAr: text(body.descriptionAr, "descriptionAr"),
      price: price as number | null,
      sku: internalRef(body.sku, "sku"),
      posRef: internalRef(body.posRef, "posRef"),
    };
    if (!row.nameEn && !row.nameAr) throw bad("Give the dish a name in English or Arabic");
    await assertSections(t.brandId!, categoryIds);
    await db.insert(products).values(row);
    for (const categoryId of categoryIds) await db.insert(placements).values({ categoryId, productId: row.id, sort: await nextSort(categoryId) });
    await audit(db, { ...actorOf(p), action: "create", entity: "product", entityId: row.id, after: { ...row, categoryIds } });
    return c.json(row, 201);
  });

  /**
   * Duplicate a dish: a new draft dish with the same names (marked as a copy), description, price,
   * photo, tags, hours, sizes and extras, placed right after the original in each of its sections.
   * SKU and POS codes are not copied (they belong to one item). Like any new dish, branches turn it
   * on themselves, and guests see it after a publish.
   */
  app.post("/products/:id/duplicate", async (c) => {
    const p = merchant(c);
    const id = c.req.param("id");
    const t = await productTarget(db, p, id);
    const [src] = await db.select().from(products).where(eq(products.id, id));
    if (!src) throw notFound("Dish");
    const at = await db.select().from(placements).where(eq(placements.productId, id));
    demand(p, ["catalog.edit", ...(src.price !== null ? (["price.edit"] as const) : []), ...(at.length ? (["menu.edit"] as const) : [])], t);
    const groups = await db.select().from(schema.optionGroups).where(eq(schema.optionGroups.productId, id)).orderBy(asc(schema.optionGroups.sort));
    const opts = groups.length ? await db.select().from(schema.options).where(inArray(schema.options.groupId, groups.map((g) => g.id))).orderBy(asc(schema.options.sort)) : [];
    const row = {
      id: newId("prd"),
      brandId: src.brandId,
      nameEn: src.nameEn ? `${src.nameEn} (copy)` : "",
      nameAr: src.nameAr ? `${src.nameAr} (نسخة)` : "",
      descriptionEn: src.descriptionEn,
      descriptionAr: src.descriptionAr,
      price: src.price,
      imageUrl: src.imageUrl,
      badges: src.badges,
      dietary: src.dietary,
      photo: src.photo,
      schedule: src.schedule,
    };
    await db.transaction(async (tx) => {
      await tx.insert(products).values(row);
      for (const g of groups) {
        const groupId = newId("grp");
        await tx.insert(schema.optionGroups).values({ id: groupId, productId: row.id, kind: g.kind, nameEn: g.nameEn, nameAr: g.nameAr, minChoices: g.minChoices, maxChoices: g.maxChoices, sort: g.sort });
        const mine = opts.filter((o) => o.groupId === g.id);
        if (mine.length) await tx.insert(schema.options).values(mine.map((o) => ({ id: newId("opt"), groupId, nameEn: o.nameEn, nameAr: o.nameAr, price: o.price, sort: o.sort })));
      }
      // Right after the original: everything below it in the section moves down one.
      for (const pl of at) {
        await tx.update(placements).set({ sort: sql`${placements.sort} + 1` }).where(and(eq(placements.categoryId, pl.categoryId), gt(placements.sort, pl.sort)));
        await tx.insert(placements).values({ categoryId: pl.categoryId, productId: row.id, sort: pl.sort + 1 });
      }
      await audit(tx, { ...actorOf(p), action: "create", entity: "product", entityId: row.id, after: { ...row, duplicatedFrom: id, categoryIds: at.map((x) => x.categoryId) } });
    });
    return c.json({ ...row, duplicatedFrom: id, categoryIds: at.map((x) => x.categoryId) }, 201);
  });

  /** Archive a dish: it keeps its id and placements but leaves every branch menu on the next publish. */
  app.post("/products/:id/archive", async (c) => setProductArchived(c.req.param("id"), merchant(c), true).then((r) => c.json(r)));
  /** Bring an archived dish back, in the sections and branches it was in. */
  app.post("/products/:id/restore", async (c) => setProductArchived(c.req.param("id"), merchant(c), false).then((r) => c.json(r)));

  const setProductArchived = async (id: string, p: Principal, archive: boolean) => {
    const t = await productTarget(db, p, id);
    demand(p, "catalog.edit", t);
    const archivedAt = archive ? new Date() : null;
    await db.update(products).set({ archivedAt, updatedAt: new Date() }).where(eq(products.id, id));
    // Restoring is logged as an update so it counts as an edit for approvals, like archiving does.
    await audit(db, { ...actorOf(p), action: archive ? "archive" : "update", entity: "product", entityId: id, after: { archivedAt } });
    return { id, archivedAt };
  };

  /** Put a dish in exactly these sections: { categoryIds }. New placements go to the end of each section. */
  app.put("/products/:id/sections", async (c) => {
    const p = merchant(c);
    const id = c.req.param("id");
    const t = await productTarget(db, p, id);
    demand(p, "menu.edit", t);
    const categoryIds = idList((await c.req.json<{ categoryIds?: unknown }>()).categoryIds, "categoryIds");
    await assertSections(t.brandId, categoryIds);
    const before = (await db.select({ categoryId: placements.categoryId }).from(placements).where(eq(placements.productId, id))).map((r) => r.categoryId);
    const removed = before.filter((x) => !categoryIds.includes(x));
    if (removed.length) await db.delete(placements).where(and(eq(placements.productId, id), inArray(placements.categoryId, removed)));
    for (const categoryId of categoryIds.filter((x) => !before.includes(x))) await db.insert(placements).values({ categoryId, productId: id, sort: await nextSort(categoryId) });
    await audit(db, { ...actorOf(p), action: "update", entity: "product", entityId: id, before: { categoryIds: before }, after: { categoryIds } });
    return c.json({ id, categoryIds });
  });

  /* ----- sections ----- */

  /** New section at the end: { nameEn, nameAr }. */
  app.post("/brands/:brandId/categories", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.edit", t);
    const body = await c.req.json<Record<string, unknown>>();
    const [last] = await db.select({ m: max(categories.sort) }).from(categories).where(eq(categories.brandId, t.brandId!));
    const row = { id: newId("cat"), brandId: t.brandId!, nameEn: text(body.nameEn, "nameEn"), nameAr: text(body.nameAr, "nameAr"), sort: (last?.m ?? -1) + 1 };
    if (!row.nameEn && !row.nameAr) throw bad("Give the section a name in English or Arabic");
    await db.insert(categories).values(row);
    await logSection(p, t.brandId!, { section: row.id, created: row });
    return c.json(row, 201);
  });

  /** Rename a section: { nameEn?, nameAr? }. */
  app.patch("/categories/:id", async (c) => {
    const p = merchant(c);
    const { t, category } = await categoryTarget(p, c.req.param("id"));
    demand(p, "catalog.edit", t);
    const body = await c.req.json<Record<string, unknown>>();
    const set = {
      ...("nameEn" in body ? { nameEn: text(body.nameEn, "nameEn") } : {}),
      ...("nameAr" in body ? { nameAr: text(body.nameAr, "nameAr") } : {}),
    };
    if (!(set.nameEn ?? category.nameEn) && !(set.nameAr ?? category.nameAr)) throw bad("A section needs a name in English or Arabic");
    await db.update(categories).set(set).where(eq(categories.id, category.id));
    await logSection(p, t.brandId, { section: category.id, ...set }, { nameEn: category.nameEn, nameAr: category.nameAr });
    return c.json({ ...category, ...set });
  });

  /** Archive a section: its dishes stay in the catalog (and in other sections); the section leaves menus on the next publish. */
  app.post("/categories/:id/archive", async (c) => setSectionArchived(c.req.param("id"), merchant(c), true).then((r) => c.json(r)));
  app.post("/categories/:id/restore", async (c) => setSectionArchived(c.req.param("id"), merchant(c), false).then((r) => c.json(r)));

  const setSectionArchived = async (id: string, p: Principal, archive: boolean) => {
    const { t } = await categoryTarget(p, id);
    demand(p, "catalog.edit", t);
    const archivedAt = archive ? new Date() : null;
    await db.update(categories).set({ archivedAt }).where(eq(categories.id, id));
    await logSection(p, t.brandId, { section: id, archivedAt });
    return { id, archivedAt };
  };

  /** Order of the brand's live sections: { categoryIds } listing each of them once. Archived ones keep their place after. */
  app.put("/brands/:brandId/categories/order", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "menu.edit", t);
    const ids = idList((await c.req.json<{ categoryIds?: unknown }>()).categoryIds, "categoryIds");
    const live = (await db.select({ id: categories.id }).from(categories).where(and(eq(categories.brandId, t.brandId!), isNull(categories.archivedAt)))).map((r) => r.id);
    if (ids.length !== live.length || ids.some((id) => !live.includes(id))) throw bad("List every section of the brand exactly once");
    const archived = (await db.select({ id: categories.id }).from(categories).where(eq(categories.brandId, t.brandId!)).orderBy(asc(categories.sort))).map((r) => r.id).filter((id) => !live.includes(id));
    await db.transaction(async (tx) => {
      for (const [sort, id] of [...ids, ...archived].entries()) await tx.update(categories).set({ sort }).where(eq(categories.id, id));
    });
    await logSection(p, t.brandId!, { sectionOrder: ids });
    return c.json({ categoryIds: ids });
  });

  /**
   * Order of the dishes in one section: { productIds } listing each of its live dishes once.
   * Archived dishes keep their placement at the end, so restoring one brings it back here.
   */
  app.put("/categories/:id/products", async (c) => {
    const p = merchant(c);
    const { t, category } = await categoryTarget(p, c.req.param("id"));
    demand(p, "menu.edit", t);
    const ids = idList((await c.req.json<{ productIds?: unknown }>()).productIds, "productIds");
    const rows = await db
      .select({ productId: placements.productId, archivedAt: products.archivedAt })
      .from(placements)
      .innerJoin(products, eq(products.id, placements.productId))
      .where(eq(placements.categoryId, category.id))
      .orderBy(asc(placements.sort));
    const live = rows.filter((r) => !r.archivedAt).map((r) => r.productId);
    if (ids.length !== live.length || ids.some((id) => !live.includes(id))) throw bad("List every dish of the section exactly once. Use the dish's sections to add or remove it.");
    const order = [...ids, ...rows.filter((r) => r.archivedAt).map((r) => r.productId)];
    await db.transaction(async (tx) => {
      for (const [sort, productId] of order.entries()) await tx.update(placements).set({ sort }).where(and(eq(placements.categoryId, category.id), eq(placements.productId, productId)));
    });
    await logSection(p, t.brandId, { section: category.id, dishOrder: ids });
    return c.json({ productIds: ids });
  });

  /** Take one dish out of one section. The dish stays in the catalog and in its other sections. */
  app.delete("/categories/:id/products/:productId", async (c) => {
    const p = merchant(c);
    const { t, category } = await categoryTarget(p, c.req.param("id"));
    demand(p, "menu.edit", t);
    const productId = c.req.param("productId");
    const where = and(eq(placements.categoryId, category.id), eq(placements.productId, productId));
    const [row] = await db.select().from(placements).where(where);
    if (!row) throw notFound("Placement");
    await db.delete(placements).where(where);
    await audit(db, { ...actorOf(p), action: "update", entity: "product", entityId: productId, before: { placement: row }, after: { removedFrom: category.id } });
    return c.json({ ok: true });
  });
}
