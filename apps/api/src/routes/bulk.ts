import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, eq, inArray } from "drizzle-orm";
import type { CatalogProduct, Localized } from "@menu/core";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, brandTarget, can, demand, type Principal, type Target } from "../auth/access";
import type { Capability } from "../auth/capabilities";
import { loadBranchStates, loadCatalog } from "../catalog";
import { publishAvailability } from "../publish";
import { forgetNextRelease } from "../release-timer";
import { nextRestock } from "../restock";
import { newId, newQrToken } from "../ids";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { branches, products, optionGroups, options, categories, placements, branchProducts, branchOptionPrices, qrCodes } = schema;

const bad = (message: string) => new HTTPException(400, { message });
const nameOf = (n: Localized) => n.en || n.ar;

/**
 * A price change applied to many prices: set every price to a value, or move each by a percent or
 * an amount (piastres), then optionally round to the nearest `round` piastres (500 = 5 EGP).
 */
export type PriceChange = { set: number; round?: number } | { percent: number; round?: number } | { amount: number; round?: number };

export function checkPriceChange(c: unknown): PriceChange {
  const x = c as Record<string, unknown> | null;
  if (!x || typeof x !== "object") throw bad("change must be { set }, { percent } or { amount }");
  const kinds = ["set", "percent", "amount"].filter((k) => k in x);
  if (kinds.length !== 1) throw bad("change must have exactly one of set, percent or amount");
  const v = x[kinds[0]!];
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad(`${kinds[0]} must be a number`);
  if (kinds[0] === "set" && !(Number.isInteger(v) && v >= 0)) throw bad("set must be a whole number of piastres");
  if (kinds[0] === "amount" && !Number.isInteger(v)) throw bad("amount must be a whole number of piastres");
  if (kinds[0] === "percent" && (v <= -100 || v > 1000)) throw bad("percent must be above -100 and at most 1000");
  if (x.round !== undefined && !(Number.isInteger(x.round) && (x.round as number) > 0 && (x.round as number) <= 100000)) throw bad("round must be a whole number of piastres");
  return x as PriceChange;
}

/** The new price, or null if it would go below zero. */
export function applyPriceChange(price: number, c: PriceChange): number | null {
  let next = "set" in c ? c.set : "percent" in c ? price * (1 + c.percent / 100) : price + c.amount;
  if (c.round) next = Math.round(next / c.round) * c.round;
  next = Math.round(next);
  return next < 0 ? null : next;
}

/** Products picked by id and/or by section, in catalog order, without repeats. */
function pick(catalog: { products: CatalogProduct[]; categories: { id: string; productIds: string[] }[] }, productIds: unknown, categoryIds: unknown): CatalogProduct[] {
  if (productIds !== undefined && !(Array.isArray(productIds) && productIds.every((x) => typeof x === "string"))) throw bad("productIds must be a list of ids");
  if (categoryIds !== undefined && !(Array.isArray(categoryIds) && categoryIds.every((x) => typeof x === "string"))) throw bad("categoryIds must be a list of ids");
  const want = new Set<string>(productIds as string[] | undefined);
  for (const id of (categoryIds as string[] | undefined) ?? []) {
    const cat = catalog.categories.find((c) => c.id === id);
    if (!cat) throw new HTTPException(404, { message: `Section ${id} not found` });
    for (const pid of cat.productIds) want.add(pid);
  }
  const known = new Set(catalog.products.map((p) => p.id));
  const missing = [...want].filter((id) => !known.has(id));
  if (missing.length) throw new HTTPException(404, { message: `Dish ${missing.join(", ")} not found` });
  if (!want.size) throw bad("Choose dishes with productIds or categoryIds");
  return catalog.products.filter((p) => want.has(p.id));
}

/**
 * Bulk editing (PRD section 7): many prices, many dishes or many branches in one step, with a dry
 * run to show exactly what would change. Every change still reaches guests through a publish, so
 * the usual approvals apply; publishing several branches at once is POST /brands/:id/publish.
 */
export function registerBulkRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;

  /**
   * Master prices: { productIds?, categoryIds?, change, dryRun? }. Size prices move with the base
   * price (they are full prices); add-on and choice prices stay as they are.
   */
  app.post("/brands/:brandId/bulk/prices", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "price.edit", t);
    const b = await c.req.json<{ productIds?: string[]; categoryIds?: string[]; change?: unknown; dryRun?: boolean }>();
    const change = checkPriceChange(b.change);
    const catalog = await loadCatalog(db, t.brandId!);
    const chosen = pick(catalog, b.productIds, b.categoryIds);

    const plan = chosen.map((prod) => {
      const sizes = prod.optionGroups.filter((g) => g.kind === "size").flatMap((g) => g.options);
      return {
        productId: prod.id,
        name: prod.name,
        before: prod.price,
        after: prod.price == null ? null : applyPriceChange(prod.price, change),
        sizes: sizes.map((o) => ({ optionId: o.id, name: o.name, before: o.price, after: applyPriceChange(o.price, change) })),
      };
    });
    const negative = plan.filter((x) => (x.before != null && x.after == null) || x.sizes.some((s) => s.after == null));
    if (negative.length) throw bad(`This would take some prices below zero: ${negative.map((x) => nameOf(x.name)).join(", ")}`);
    const changes = plan.filter((x) => x.before !== x.after || x.sizes.some((s) => s.before !== s.after));
    if (b.dryRun) return c.json({ applied: false, changes, unchanged: plan.length - changes.length });

    for (const x of changes) {
      if (x.before !== x.after) await db.update(products).set({ price: x.after, updatedAt: new Date() }).where(eq(products.id, x.productId));
      for (const s of x.sizes) if (s.before !== s.after) await db.update(options).set({ price: s.after! }).where(eq(options.id, s.optionId));
      await audit(db, { ...actorOf(p), action: "update", entity: "product", entityId: x.productId, before: { price: x.before, sizes: x.sizes.map((s) => [s.optionId, s.before]) }, after: { price: x.after, sizes: x.sizes.map((s) => [s.optionId, s.after]), bulk: change } });
    }
    return c.json({ applied: true, changes, unchanged: plan.length - changes.length });
  });

  /**
   * Many dishes on many branches: { branchIds, productIds?, categoryIds?, active?, availability?,
   * priceOverride?: change | null, dryRun? }. A price override change works from each branch's
   * current price (its override, or the master price); null clears overrides. Every branch is
   * checked before anything is written. Sold-out changes by people who may publish them go live at
   * once, as single dish changes do.
   */
  app.post("/brands/:brandId/bulk/branch-products", async (c) => {
    const p = merchant(c);
    const bt = await brandTarget(db, p, c.req.param("brandId"));
    const b = await c.req.json<{ branchIds?: string[]; productIds?: string[]; categoryIds?: string[]; active?: boolean; availability?: string; priceOverride?: unknown; dryRun?: boolean; forToday?: boolean }>();
    if (!Array.isArray(b.branchIds) || !b.branchIds.length) throw bad("branchIds must be a non-empty list");
    if (b.forToday && b.availability !== "sold_out") throw bad("forToday goes with availability sold_out");
    if (b.active !== undefined && typeof b.active !== "boolean") throw bad("active must be true or false");
    if (b.availability !== undefined && !["available", "sold_out", "hidden"].includes(b.availability)) throw bad("availability must be available, sold_out or hidden");
    const override = b.priceOverride === undefined ? undefined : b.priceOverride === null ? null : checkPriceChange(b.priceOverride);
    if (b.active === undefined && b.availability === undefined && override === undefined) throw bad("Nothing to change: send active, availability or priceOverride");
    if (b.active === false && (b.availability !== undefined || override !== undefined)) throw bad("Removing dishes from a branch can't be combined with other changes");

    const branchIds = [...new Set(b.branchIds)];
    const rows = await db.select({ id: branches.id, nameEn: branches.nameEn, timezone: branches.timezone }).from(branches).where(eq(branches.brandId, bt.brandId!));
    if (branchIds.some((id) => !rows.some((r) => r.id === id))) throw new HTTPException(404, { message: "Branch not found in this brand" });
    const catalog = await loadCatalog(db, bt.brandId!);
    const chosen = pick(catalog, b.productIds, b.categoryIds);

    // Permissions first, for every branch, so nothing is half done.
    const live: Record<string, boolean> = {};
    for (const branchId of branchIds) {
      const t: Target = { orgId: bt.orgId, brandId: bt.brandId!, branchId };
      const caps: Capability[] = [];
      if (b.active !== undefined) caps.push("branch.assign");
      if (override !== undefined) caps.push("branch.price.edit");
      live[branchId] = b.availability !== undefined && can(p, "availability.publish", t);
      if (b.availability !== undefined && !live[branchId]) caps.push("availability.submit");
      demand(p, caps, t);
    }

    type Row = { branchId: string; productId: string; name: Localized; before: { active: boolean; availability: string | null; price: number | null }; after: { active: boolean; availability: string | null; price: number | null } };
    const plan: Row[] = [];
    for (const branchId of branchIds) {
      const states = new Map((await loadBranchStates(db, branchId)).map((s) => [s.productId, s]));
      for (const prod of chosen) {
        const s = states.get(prod.id);
        const before = { active: !!s, availability: s?.availability ?? null, price: s?.priceOverride ?? null };
        const active = b.active ?? before.active;
        if (!active && !before.active) continue; // Only touch dishes the branch sells, unless asked to add them.
        let price = before.price;
        if (override === null) price = null;
        else if (override) {
          const base = before.price ?? prod.price;
          price = base == null ? null : applyPriceChange(base, override);
          if (base != null && price == null) throw bad(`This would take ${nameOf(prod.name)} below zero`);
          if (price === prod.price) price = null; // Same as the master price: no override needed.
        }
        const after = active ? { active, availability: b.availability ?? before.availability ?? "available", price } : { active: false, availability: null, price: null };
        if (JSON.stringify(before) !== JSON.stringify(after)) plan.push({ branchId, productId: prod.id, name: prod.name, before, after });
      }
    }
    const summary = branchIds.map((id) => ({ branchId: id, name: rows.find((r) => r.id === id)!.nameEn, changes: plan.filter((x) => x.branchId === id).length }));
    if (b.dryRun) return c.json({ applied: false, branches: summary, changes: plan });

    const releases: Record<string, string | null> = {};
    for (const branchId of branchIds) {
      const mine = plan.filter((x) => x.branchId === branchId);
      if (!mine.length) continue;
      const off = mine.filter((x) => !x.after.active).map((x) => x.productId);
      if (off.length) await db.delete(branchProducts).where(and(eq(branchProducts.branchId, branchId), inArray(branchProducts.productId, off)));
      const on = mine.filter((x) => x.after.active);
      if (on.length) {
        // Sold out "for today only" comes back by itself the next morning (restock.ts); other availability changes cancel that.
        const soldOutUntil = b.forToday ? nextRestock(new Date(), rows.find((r) => r.id === branchId)!.timezone) : null;
        for (const x of on) {
          const set = { availability: x.after.availability as "available", priceOverride: x.after.price, ...(b.availability !== undefined ? { soldOutUntil } : {}), updatedAt: new Date() };
          await db.insert(branchProducts).values({ branchId, productId: x.productId, ...set }).onConflictDoUpdate({ target: [branchProducts.branchId, branchProducts.productId], set });
        }
      }
      // Logged once per branch; the editor counts as an author of these changes for approvals.
      await audit(db, { ...actorOf(p), action: "update", entity: "branch", entityId: branchId, after: { bulk: { active: b.active, availability: b.availability, priceOverride: override }, products: mine.map(({ productId, before, after }) => ({ productId, before, after })) } });
      if (live[branchId]) releases[branchId] = (await publishAvailability(db, store, branchId, actorOf(p)))?.publicationId ?? null;
    }
    if (b.forToday) await forgetNextRelease(store.kv);
    return c.json({ applied: true, branches: summary.map((s) => ({ ...s, publishedAvailability: releases[s.branchId] ?? null })), changes: plan });
  });

  /**
   * Copy another branch's setup (which dishes it sells, its branch prices and option prices, and
   * sold-out states) onto this branch: { fromBranchId, prices?: true }. Replaces this branch's
   * draft setup; guests see it at the next publish.
   */
  app.post("/branches/:branchId/copy-setup", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    const b = await c.req.json<{ fromBranchId?: string; prices?: boolean }>();
    if (!b.fromBranchId || b.fromBranchId === t.branchId) throw bad("fromBranchId must be another branch");
    const from = await branchTarget(db, p, b.fromBranchId);
    if (from.brandId !== t.brandId) throw bad("Both branches must belong to the same brand");
    demand(p, "catalog.view", from);
    const withPrices = b.prices ?? true;
    demand(p, ["branch.assign", ...(withPrices ? (["branch.price.edit"] as const) : [])], t);
    return c.json(await copySetup(p, from.branchId, t.branchId, withPrices));
  });

  const copySetup = async (p: Principal, fromId: string, toId: string, withPrices: boolean) => {
    const source = await loadBranchStates(db, fromId);
    const before = await loadBranchStates(db, toId);
    const keepPrice = new Map(before.map((s) => [s.productId, s]));
    await db.delete(branchProducts).where(eq(branchProducts.branchId, toId));
    if (withPrices) await db.delete(branchOptionPrices).where(eq(branchOptionPrices.branchId, toId));
    if (source.length) {
      await db.insert(branchProducts).values(
        source.map((s) => ({ branchId: toId, productId: s.productId, availability: s.availability, priceOverride: withPrices ? s.priceOverride : (keepPrice.get(s.productId)?.priceOverride ?? null) })),
      );
    }
    const optionPrices = withPrices ? source.flatMap((s) => Object.entries(s.optionPriceOverrides).map(([optionId, price]) => ({ branchId: toId, optionId, price }))) : [];
    if (optionPrices.length) await db.insert(branchOptionPrices).values(optionPrices);
    await audit(db, { ...actorOf(p), action: "update", entity: "branch", entityId: toId, before: { branchStates: before }, after: { copiedFrom: fromId, prices: withPrices, dishes: source.length } });
    return { copiedFrom: fromId, dishes: source.length, branchPrices: withPrices ? source.filter((s) => s.priceOverride != null).length : 0, optionPrices: optionPrices.length };
  };

  /**
   * Open a new branch set up like an existing one: { slug, nameEn, nameAr, copyFrom, prices?: true }.
   * It gets its own QR code; nothing is published until someone publishes it.
   */
  app.post("/brands/:brandId/branches/clone", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    const b = await c.req.json<{ slug?: string; nameEn?: string; nameAr?: string; copyFrom?: string; prices?: boolean }>();
    if (!b.slug || !/^[a-z0-9-]{1,60}$/.test(b.slug)) throw bad("slug must be lowercase letters, numbers and dashes");
    if (!b.nameEn?.trim() || !b.nameAr?.trim()) throw bad("nameEn and nameAr are required");
    if (!b.copyFrom) throw bad("copyFrom is required");
    const from = await branchTarget(db, p, b.copyFrom);
    if (from.brandId !== t.brandId) throw bad("The branch to copy must belong to this brand");
    const withPrices = b.prices ?? true;
    demand(p, ["branch.manage", "branch.assign", ...(withPrices ? (["branch.price.edit"] as const) : [])], t);
    demand(p, "catalog.view", from);
    if ((await db.select({ id: branches.id }).from(branches).where(and(eq(branches.brandId, t.brandId!), eq(branches.slug, b.slug)))).length) throw new HTTPException(409, { message: "A branch of this brand already uses that slug" });
    const row = { id: newId("brn"), brandId: t.brandId!, slug: b.slug, nameEn: b.nameEn.trim(), nameAr: b.nameAr.trim() };
    await db.insert(branches).values(row);
    const token = newQrToken();
    await db.insert(qrCodes).values({ token, branchId: row.id, label: "Tables" });
    await audit(db, { ...actorOf(p), action: "create", entity: "branch", entityId: row.id, after: { ...row, copiedFrom: from.branchId } });
    const copied = await copySetup(p, from.branchId, row.id, withPrices);
    return c.json({ ...row, qrToken: token, ...copied }, 201);
  });

  /**
   * Reuse sections from another brand of the organization: { fromBrandId, categoryIds }. Each
   * section is copied with its dishes (names, descriptions, photos, prices and options). Copying
   * the same dish again reuses the copy made the first time instead of making another.
   */
  app.post("/brands/:brandId/categories/copy", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, ["catalog.edit", "price.edit", "menu.edit"], t);
    const b = await c.req.json<{ fromBrandId?: string; categoryIds?: string[] }>();
    if (!b.fromBrandId || b.fromBrandId === t.brandId) throw bad("fromBrandId must be another brand");
    const from = await brandTarget(db, p, b.fromBrandId);
    demand(p, "catalog.view", from);
    if (!Array.isArray(b.categoryIds) || !b.categoryIds.length) throw bad("categoryIds must be a non-empty list");
    const source = await loadCatalog(db, from.brandId!);
    const cats = b.categoryIds.map((id) => {
      const cat = source.categories.find((x) => x.id === id);
      if (!cat) throw new HTTPException(404, { message: `Section ${id} not found in that brand` });
      return cat;
    });
    const byId = new Map(source.products.map((x) => [x.id, x]));
    const existing = new Map(
      (await db.select({ id: products.id, importKey: products.importKey }).from(products).where(eq(products.brandId, t.brandId!))).filter((r) => r.importKey).map((r) => [r.importKey!, r.id]),
    );
    let sort = (await db.select({ sort: categories.sort }).from(categories).where(eq(categories.brandId, t.brandId!))).reduce((m, r) => Math.max(m, r.sort), -1) + 1;

    const made: { categoryId: string; from: string; dishes: number; newDishes: number }[] = [];
    for (const cat of cats) {
      const categoryId = newId("cat");
      await db.insert(categories).values({ id: categoryId, brandId: t.brandId!, nameEn: cat.name.en, nameAr: cat.name.ar, sort: sort++ });
      let newDishes = 0;
      const ids: string[] = [];
      for (const pid of cat.productIds) {
        const src = byId.get(pid);
        if (!src) continue;
        const key = `copy:${src.id}`;
        let id = existing.get(key);
        if (!id) {
          id = newId("prd");
          await db.insert(products).values({ id, brandId: t.brandId!, nameEn: src.name.en, nameAr: src.name.ar, descriptionEn: src.description.en, descriptionAr: src.description.ar, price: src.price, imageUrl: src.imageUrl, photo: src.photo ?? null, badges: src.badges ?? [], dietary: src.dietary ?? [], importKey: key });
          for (const [gi, g] of src.optionGroups.entries()) {
            const groupId = newId("grp");
            await db.insert(optionGroups).values({ id: groupId, productId: id, kind: g.kind, nameEn: g.name.en, nameAr: g.name.ar, sort: gi });
            if (g.options.length) await db.insert(options).values(g.options.map((o, oi) => ({ id: newId("opt"), groupId, nameEn: o.name.en, nameAr: o.name.ar, price: o.price, sort: oi })));
          }
          await audit(db, { ...actorOf(p), action: "create", entity: "product", entityId: id, after: { copiedFrom: src.id, name: src.name, price: src.price } });
          existing.set(key, id);
          newDishes++;
        }
        if (!ids.includes(id)) ids.push(id);
      }
      if (ids.length) await db.insert(placements).values(ids.map((productId, i) => ({ categoryId, productId, sort: i })));
      made.push({ categoryId, from: cat.id, dishes: ids.length, newDishes });
    }
    await audit(db, { ...actorOf(p), action: "update", entity: "brand", entityId: t.brandId!, after: { copiedSections: made, fromBrandId: from.brandId } });
    return c.json({ sections: made }, 201);
  });
}
