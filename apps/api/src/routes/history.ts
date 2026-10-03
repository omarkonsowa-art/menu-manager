import type { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import type { CatalogCategory, CatalogProduct, Localized } from "@menu/core";
import { schema } from "@menu/db";
import { audit } from "../audit";
import { branchTarget, brandTarget, demand } from "../auth/access";
import { diffSources, stableStringify, type MenuSource } from "../approvals/changes";
import { loadCatalog } from "../catalog";
import { publicationOf } from "../publish";
import { sha256 } from "../ids";
import { actorOf, merchant, type ApiDeps, type AppEnv } from "../env";

const { publications, branches, users, products, optionGroups, options, categories, placements } = schema;

const nameOf = (n: Localized) => n.en || n.ar;
const money = (minor: number | null | undefined) => (minor == null ? "no price" : (minor / 100).toFixed(minor % 100 ? 2 : 0));
const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

type Catalog = { products: CatalogProduct[]; categories: CatalogCategory[] };

/** Plain-language differences between two versions of a brand's master catalog. */
export function catalogChanges(before: Catalog | null, after: Catalog): string[] {
  if (!before) return [`${after.products.length} dishes in ${after.categories.length} sections`];
  const out: string[] = [];
  const old = new Map(before.products.map((p) => [p.id, p]));
  for (const p of after.products) {
    const o = old.get(p.id);
    if (!o) {
      out.push(`${nameOf(p.name)}: added`);
      continue;
    }
    if (!same(o.name, p.name)) out.push(`Renamed: ${nameOf(o.name)} → ${nameOf(p.name)}`);
    if (o.price !== p.price) out.push(`${nameOf(p.name)}: price ${money(o.price)} → ${money(p.price)}`);
    const optionPrices = (x: CatalogProduct) => x.optionGroups.flatMap((g) => g.options.map((op) => [op.id, op.price]));
    if (!same(optionPrices(o), optionPrices(p))) out.push(`${nameOf(p.name)}: option prices changed`);
    if (!same([o.description, o.imageUrl, o.photo ?? null, o.optionGroups.map((g) => [g.name, g.options.map((op) => op.name)])], [p.description, p.imageUrl, p.photo ?? null, p.optionGroups.map((g) => [g.name, g.options.map((op) => op.name)])]))
      out.push(`${nameOf(p.name)}: description, photo or options changed`);
    if (!same([o.badges ?? [], o.dietary ?? []], [p.badges ?? [], p.dietary ?? []])) out.push(`${nameOf(p.name)}: badges or dietary tags changed`);
  }
  const oldCats = new Map(before.categories.map((c) => [c.id, c]));
  for (const c of after.categories) {
    const o = oldCats.get(c.id);
    if (!o) out.push(`Section added: ${nameOf(c.name)}`);
    else {
      if (!same(o.name, c.name)) out.push(`Section renamed: ${nameOf(o.name)} → ${nameOf(c.name)}`);
      if (!same(o.productIds, c.productIds)) out.push(`Section ${nameOf(c.name)}: dishes or order changed`);
    }
  }
  if (!same(before.categories.map((c) => c.id), after.categories.map((c) => c.id)) && before.categories.length === after.categories.length) out.push("Sections reordered");
  return out;
}

const catalogOf = (s: MenuSource): Catalog => ({ products: s.products, categories: s.categories });

/**
 * Version history (PRD section 10). Every publish is kept as an immutable version. A branch can go
 * back to one (routes/approvals.ts, through approval), and a brand can put its master catalog back
 * to the content of any version a branch published; that edits the draft, so each branch's next
 * publish goes through the usual price and catalog approvals.
 */
export function registerHistoryRoutes(app: Hono<AppEnv>, deps: ApiDeps) {
  const { db, store } = deps;

  /** A branch's versions, newest first, each with what it changed from the one before. */
  app.get("/branches/:branchId/history", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 50, 1), 200);
    const rows = await db
      .select({ pub: publications, name: users.name, email: users.email })
      .from(publications)
      .leftJoin(users, eq(users.id, publications.publishedBy))
      .where(eq(publications.branchId, t.branchId))
      .orderBy(desc(publications.createdAt), desc(publications.id))
      .limit(limit + 1);
    const [branch] = await db.select({ live: branches.livePublicationId }).from(branches).where(eq(branches.id, t.branchId));
    return c.json(
      rows.slice(0, limit).map(({ pub, name, email }, i) => {
        const prev = rows[i + 1]?.pub.source as MenuSource | null | undefined;
        const source = pub.source as MenuSource | null;
        return {
          id: pub.id,
          publishedAt: pub.createdAt,
          kind: pub.kind,
          restoredFrom: pub.restoredFrom,
          publishedBy: { id: pub.publishedBy, name: name || email || pub.publishedBy },
          approvalRequestId: pub.approvalRequestId,
          selfApproved: pub.selfApproved,
          live: pub.id === branch?.live,
          canRestore: !!source && pub.id !== branch?.live,
          changes: source ? diffSources(prev ?? null, source).map(({ category, text }) => ({ category, text })) : [],
        };
      }),
    );
  });

  /** One version: the snapshot guests saw. */
  app.get("/branches/:branchId/history/:publicationId", async (c) => {
    const p = merchant(c);
    const t = await branchTarget(db, p, c.req.param("branchId"));
    demand(p, "catalog.view", t);
    const pub = await publicationOf(db, t.branchId, c.req.param("publicationId"));
    if (!pub) throw new HTTPException(404, { message: "Version not found for this branch" });
    const obj = await store.r2.get(pub.snapshotKey);
    return c.json({ id: pub.id, publishedAt: pub.createdAt, kind: pub.kind, restoredFrom: pub.restoredFrom, snapshot: obj ? JSON.parse(await obj.text()) : null });
  });

  /**
   * Versions of the brand's master catalog as branches published them, newest first. The same
   * catalog published to several branches is one version.
   */
  app.get("/brands/:brandId/catalog/history", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, "catalog.view", t);
    const branchRows = await db.select({ id: branches.id }).from(branches).where(eq(branches.brandId, t.brandId!));
    const rows = branchRows.length
      ? await db.select().from(publications).where(inArray(publications.branchId, branchRows.map((b) => b.id))).orderBy(asc(publications.createdAt), asc(publications.id))
      : [];
    const versions: { hash: string; publicationId: string; publishedAt: Date; branchIds: string[]; catalog: Catalog }[] = [];
    const byHash = new Map<string, (typeof versions)[number]>();
    for (const r of rows) {
      const source = r.source as MenuSource | null;
      if (!source) continue;
      const catalog = catalogOf(source);
      const hash = await sha256(stableStringify(catalog));
      const seen = byHash.get(hash);
      if (seen) {
        if (!seen.branchIds.includes(r.branchId)) seen.branchIds.push(r.branchId);
        continue;
      }
      const v = { hash, publicationId: r.id, publishedAt: r.createdAt, branchIds: [r.branchId], catalog };
      versions.push(v);
      byHash.set(hash, v);
    }
    const current = await sha256(stableStringify(await loadCatalog(db, t.brandId!)));
    return c.json(
      versions
        .map((v, i) => ({
          publicationId: v.publicationId,
          publishedAt: v.publishedAt,
          branchIds: v.branchIds,
          dishes: v.catalog.products.length,
          sections: v.catalog.categories.length,
          matchesDraft: v.hash === current,
          changes: catalogChanges(versions[i - 1]?.catalog ?? null, v.catalog),
        }))
        .reverse(),
    );
  });

  /**
   * Put the master catalog back to a published version: { publicationId }. Dish names, descriptions,
   * photos, prices and option prices, section names, order and dishes come back for everything
   * that still exists. Dishes and sections added since stay as they are (listed in the answer).
   * This edits the draft only; each branch's next publish shows the changes for approval.
   */
  app.post("/brands/:brandId/catalog/restore", async (c) => {
    const p = merchant(c);
    const t = await brandTarget(db, p, c.req.param("brandId"));
    demand(p, ["catalog.edit", "price.edit", "menu.edit"], t);
    const { publicationId } = await c.req.json<{ publicationId?: string }>().catch(() => ({}) as { publicationId?: string });
    const [pub] = publicationId
      ? await db.select({ pub: publications }).from(publications).innerJoin(branches, eq(branches.id, publications.branchId)).where(and(eq(publications.id, publicationId), eq(branches.brandId, t.brandId!)))
      : [];
    if (!pub) throw new HTTPException(404, { message: "Version not found for this brand" });
    const source = pub.pub.source as MenuSource | null;
    if (!source) throw new HTTPException(400, { message: "This version is too old to restore" });
    const target = catalogOf(source);
    const now = await loadCatalog(db, t.brandId!);

    const oldIds = new Set(target.products.map((x) => x.id));
    const oldCatIds = new Set(target.categories.map((x) => x.id));
    const nowProducts = new Map(now.products.map((x) => [x.id, x]));
    const changed: string[] = [];
    const restoredCats: string[] = [];
    const result = () => ({
      restoredFrom: pub.pub.id,
      dishesChanged: changed,
      sectionsChanged: restoredCats,
      dishesAddedSince: now.products.filter((x) => !oldIds.has(x.id)).map((x) => x.id),
      sectionsAddedSince: now.categories.filter((x) => !oldCatIds.has(x.id)).map((x) => x.id),
    });
    // All in one transaction, so a failure part way never leaves the catalog half restored.
    await db.transaction(async (tx) => {
      for (const old of target.products) {
        const cur = nowProducts.get(old.id);
        if (!cur || same(cur, old)) continue;
        const set = { nameEn: old.name.en, nameAr: old.name.ar, descriptionEn: old.description.en, descriptionAr: old.description.ar, price: old.price, imageUrl: old.imageUrl, photo: old.photo ?? null, badges: old.badges ?? [], dietary: old.dietary ?? [] };
        await tx.update(products).set({ ...set, updatedAt: new Date() }).where(eq(products.id, old.id));
        const groupIds = new Set(cur.optionGroups.map((g) => g.id));
        const optionIds = new Set(cur.optionGroups.flatMap((g) => g.options.map((o) => o.id)));
        for (const g of old.optionGroups) {
          if (groupIds.has(g.id)) await tx.update(optionGroups).set({ nameEn: g.name.en, nameAr: g.name.ar }).where(eq(optionGroups.id, g.id));
          for (const o of g.options) if (optionIds.has(o.id)) await tx.update(options).set({ nameEn: o.name.en, nameAr: o.name.ar, price: o.price }).where(eq(options.id, o.id));
        }
        // Logged as a product update, so whoever restores counts as an author of the price changes.
        await audit(tx, { ...actorOf(p), action: "update", entity: "product", entityId: old.id, before: cur, after: { ...old, restoredFrom: pub.pub.id } });
        changed.push(old.id);
      }

      const nowCats = new Map(now.categories.map((x) => [x.id, x]));
      for (const [i, old] of target.categories.entries()) {
        const cur = nowCats.get(old.id);
        if (!cur) continue;
        await tx.update(categories).set({ nameEn: old.name.en, nameAr: old.name.ar, sort: i }).where(eq(categories.id, old.id));
        if (!same(cur.productIds, old.productIds)) {
          await tx.delete(placements).where(eq(placements.categoryId, old.id));
          // Dishes added since the version stay in the sections they were put in, after the restored ones.
          const ids = [...old.productIds.filter((id) => nowProducts.has(id)), ...cur.productIds.filter((id) => !oldIds.has(id))];
          if (ids.length) await tx.insert(placements).values(ids.map((productId, sort) => ({ categoryId: old.id, productId, sort })));
        }
        if (!same(cur, old) || now.categories.indexOf(cur) !== i) restoredCats.push(old.id);
      }
      // Sections added since keep their order, after the restored ones.
      for (const [j, cat] of now.categories.filter((x) => !oldCatIds.has(x.id)).entries()) await tx.update(categories).set({ sort: target.categories.length + j }).where(eq(categories.id, cat.id));
      await audit(tx, { ...actorOf(p), action: "restore", entity: "brand", entityId: t.brandId!, after: result() });
    });
    return c.json(result());
  });
}
