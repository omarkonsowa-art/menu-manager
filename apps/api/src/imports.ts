import { and, eq, inArray } from "drizzle-orm";
import { buildPreview, readMenuWorkbook, type ImportPreview, type PreviewProduct } from "@menu/importer";
import { schema, type Db } from "@menu/db";
import { newId } from "./ids";
import { audit, type AuditActor } from "./audit";

const { products, optionGroups, options, categories, placements, importJobs } = schema;

export async function createImportJob(db: Db, brandId: string, fileName: string, data: ArrayBuffer, by: AuditActor) {
  const preview = buildPreview(await readMenuWorkbook(data));
  const id = newId("imp");
  await db.insert(importJobs).values({ id, brandId, fileName, status: "previewed", preview, createdBy: by.actor });
  return { id, preview };
}

export interface AcceptResult {
  created: number;
  updated: number;
  unchanged: number;
  categoriesCreated: number;
  priceChanges: { productId: string; name: string; from: number | null; to: number | null }[];
}

/** Sync a product's option groups in place, keeping option ids so branch option prices survive re-imports. */
async function syncOptions(tx: Db, productId: string, p: PreviewProduct) {
  const existingGroups = await tx.select().from(optionGroups).where(eq(optionGroups.productId, productId));
  const existingOptions = existingGroups.length
    ? await tx.select().from(options).where(inArray(options.groupId, existingGroups.map((g) => g.id)))
    : [];
  const keptGroups = new Set<string>();
  const keptOptions = new Set<string>();

  for (const [gi, g] of p.optionGroups.entries()) {
    const match = existingGroups.find((e) => e.kind === g.kind && !keptGroups.has(e.id));
    const groupId = match?.id ?? newId("grp");
    if (match) await tx.update(optionGroups).set({ nameEn: g.name.en, nameAr: g.name.ar, sort: gi }).where(eq(optionGroups.id, groupId));
    else await tx.insert(optionGroups).values({ id: groupId, productId, kind: g.kind, nameEn: g.name.en, nameAr: g.name.ar, sort: gi });
    keptGroups.add(groupId);

    for (const [oi, o] of g.options.entries()) {
      const om = existingOptions.find(
        (e) => e.groupId === groupId && e.nameEn.toLowerCase() === o.name.en.toLowerCase() && !keptOptions.has(e.id),
      );
      if (om) {
        await tx.update(options).set({ nameEn: o.name.en, nameAr: o.name.ar, price: o.price, sort: oi }).where(eq(options.id, om.id));
        keptOptions.add(om.id);
      } else {
        const id = newId("opt");
        await tx.insert(options).values({ id, groupId, nameEn: o.name.en, nameAr: o.name.ar, price: o.price, sort: oi });
        keptOptions.add(id);
      }
    }
  }
  const staleOptions = existingOptions.filter((o) => !keptOptions.has(o.id) && keptGroups.has(o.groupId)).map((o) => o.id);
  if (staleOptions.length) await tx.delete(options).where(inArray(options.id, staleOptions));
  const staleGroups = existingGroups.filter((g) => !keptGroups.has(g.id)).map((g) => g.id);
  if (staleGroups.length) await tx.delete(optionGroups).where(inArray(optionGroups.id, staleGroups));
}

/**
 * Apply a previewed import to the brand's master catalog. Products are matched by import key,
 * so re-importing an updated sheet updates products in place: their ids, branch activations
 * and branch price overrides are untouched. Products missing from the sheet are left alone.
 */
export async function acceptImport(db: Db, jobId: string, by: AuditActor): Promise<AcceptResult> {
  return db.transaction(async (tx) => {
    const [job] = await tx.select().from(importJobs).where(eq(importJobs.id, jobId));
    if (!job) throw new Error("Import not found");
    if (job.status !== "previewed") throw new Error(`Import already ${job.status}`);
    const preview = job.preview as ImportPreview;
    const brandId = job.brandId;
    const result: AcceptResult = { created: 0, updated: 0, unchanged: 0, categoriesCreated: 0, priceChanges: [] };

    const existingCats = await tx.select().from(categories).where(eq(categories.brandId, brandId));
    const catIds = new Map<string, string>();
    for (const [i, c] of preview.categories.entries()) {
      const match = existingCats.find((e) => e.nameEn.toLowerCase() === c.key);
      if (match) {
        await tx.update(categories).set({ nameEn: c.name.en, nameAr: c.name.ar, sort: i }).where(eq(categories.id, match.id));
        catIds.set(c.key, match.id);
      } else {
        const id = newId("cat");
        await tx.insert(categories).values({ id, brandId, nameEn: c.name.en, nameAr: c.name.ar, sort: i });
        catIds.set(c.key, id);
        result.categoriesCreated++;
      }
    }

    const existing = await tx.select().from(products).where(eq(products.brandId, brandId));
    const byKey = new Map(existing.filter((p) => p.importKey).map((p) => [p.importKey!, p]));
    const productIds = new Map<string, string>();

    for (const p of preview.products) {
      const fields = {
        nameEn: p.name.en,
        nameAr: p.name.ar,
        descriptionEn: p.description.en,
        descriptionAr: p.description.ar,
        price: p.price,
      };
      const match = byKey.get(p.importKey);
      if (match) {
        const changed = (Object.keys(fields) as (keyof typeof fields)[]).some((k) => match[k] !== fields[k]);
        if (match.price !== p.price) result.priceChanges.push({ productId: match.id, name: p.name.en, from: match.price, to: p.price });
        if (changed) {
          await tx.update(products).set({ ...fields, updatedAt: new Date() }).where(eq(products.id, match.id));
          result.updated++;
        } else result.unchanged++;
        productIds.set(p.importKey, match.id);
        await syncOptions(tx, match.id, p);
      } else {
        const id = newId("prd");
        await tx.insert(products).values({ id, brandId, importKey: p.importKey, ...fields });
        productIds.set(p.importKey, id);
        result.created++;
        await syncOptions(tx, id, p);
      }
    }

    const touched = [...catIds.values()];
    if (touched.length) await tx.delete(placements).where(inArray(placements.categoryId, touched));
    // Keep the sheet's row order inside each category.
    const rows = preview.products
      .flatMap((p) => p.placements.map((pl) => ({ categoryId: catIds.get(pl.categoryKey)!, productId: productIds.get(p.importKey)!, sort: pl.row })))
      .sort((a, b) => a.sort - b.sort);
    if (rows.length) await tx.insert(placements).values(rows);

    await tx.update(importJobs).set({ status: "accepted" }).where(and(eq(importJobs.id, jobId)));
    await audit(tx, { ...by, action: "import.accept", entity: "brand", entityId: brandId, after: { jobId, ...result, priceChanges: result.priceChanges.length } });
    return result;
  });
}
