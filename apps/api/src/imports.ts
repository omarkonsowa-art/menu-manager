import { and, eq, inArray, ne } from "drizzle-orm";
import { HTTPException } from "hono/http-exception";
import type { Localized } from "@menu/core";
import { buildPreview, readMenuWorkbook, type ImportPreview, type PreviewProduct } from "@menu/importer";
import { schema, type Db } from "@menu/db";
import { newId } from "./ids";
import { audit, type AuditActor } from "./audit";

const { products, optionGroups, options, categories, placements, importJobs, branchProducts, branches, branchOptionPrices, branchOptionAvailability } = schema;

export async function createImportJob(db: Db, brandId: string, fileName: string, data: ArrayBuffer, by: AuditActor) {
  const preview = buildPreview(await readMenuWorkbook(data));
  const id = newId("imp");
  await db.insert(importJobs).values({ id, brandId, fileName, status: "previewed", preview, createdBy: by.actor });
  return { id, preview };
}

/**
 * How an accepted sheet changes the catalog. Chosen on the Import page before accepting, and shown
 * in full (the plan below) so nothing changes that the person hasn't seen.
 * - merge: add new dishes and sections, update dishes already here, add the sheet's placements.
 *   Never takes anything out and never reorders what is already here. The default.
 * - update: only update dishes already in the catalog (names, descriptions, prices, options).
 *   Adds nothing and leaves every section alone.
 * - replace: merge, and then make each section in the sheet match it exactly: dishes not listed
 *   there are taken out of that section, dishes follow the sheet's order, and options a dish no
 *   longer lists are removed. Sections that aren't in the sheet are left alone.
 */
export const IMPORT_MODES = ["merge", "update", "replace"] as const;
export type ImportMode = (typeof IMPORT_MODES)[number];

export function importMode(v: unknown): ImportMode {
  if (v === undefined || v === null || v === "") return "merge";
  if (!IMPORT_MODES.includes(v as ImportMode)) throw new HTTPException(400, { message: `mode must be one of: ${IMPORT_MODES.join(", ")}` });
  return v as ImportMode;
}

type Field = "nameEn" | "nameAr" | "descriptionEn" | "descriptionAr" | "price";
const FIELDS: Field[] = ["nameEn", "nameAr", "descriptionEn", "descriptionAr", "price"];
type FieldValues = { nameEn: string; nameAr: string; descriptionEn: string; descriptionAr: string; price: number | null };

export interface PlanDish {
  name: Localized;
  /** Branches that have this dish switched on, so their drafts change. */
  branches: string[];
}
export interface PlanPlacement {
  section: Localized;
  dish: Localized;
  branches: string[];
}
export interface PlanOption {
  dish: Localized;
  option: Localized;
  from?: number;
  to?: number;
  branches: string[];
}

/** Everything accepting an import would change, worked out from the catalog as it is now. */
export interface ImportPlan {
  mode: ImportMode;
  dishes: {
    added: PlanDish[];
    updated: (PlanDish & { fields: Field[]; price?: { from: number | null; to: number | null } })[];
    unchanged: number;
    /** Dishes in the sheet that "update" leaves out because they aren't in the catalog yet. */
    skipped: PlanDish[];
  };
  sections: { added: Localized[]; renamed: { from: Localized; to: Localized }[] };
  placements: { added: PlanPlacement[]; removed: PlanPlacement[]; reordered: Localized[] };
  options: { added: PlanOption[]; changed: PlanOption[]; removed: PlanOption[] };
  /** Every branch whose draft changes, named once. */
  branches: { id: string; name: Localized }[];
  /** Placements and options taken out. Accepting needs confirmRemovals when this isn't 0. */
  removals: number;
}

export interface AcceptResult {
  created: number;
  updated: number;
  unchanged: number;
  categoriesCreated: number;
  priceChanges: { productId: string; name: string; from: number | null; to: number | null }[];
  mode: ImportMode;
  placementsAdded: number;
  placementsRemoved: number;
  optionsRemoved: number;
  branches: number;
}

type GroupRow = typeof optionGroups.$inferSelect;
type OptionRow = typeof options.$inferSelect;

/** What syncing a product's options with the sheet would do, keeping option ids so branch option prices survive. */
interface OptionOps {
  groupUpdates: { id: string; nameEn: string; nameAr: string; sort: number }[];
  groupInserts: GroupRow[];
  optionUpdates: { id: string; nameEn: string; nameAr: string; price: number; sort: number; before: OptionRow }[];
  optionInserts: OptionRow[];
  optionDeletes: OptionRow[];
  groupDeletes: GroupRow[];
}

function optionOps(productId: string, existingGroups: GroupRow[], existingOptions: OptionRow[], p: PreviewProduct, removeMissing: boolean): OptionOps {
  const ops: OptionOps = { groupUpdates: [], groupInserts: [], optionUpdates: [], optionInserts: [], optionDeletes: [], groupDeletes: [] };
  const keptGroups = new Set<string>();
  const keptOptions = new Set<string>();
  for (const [gi, g] of p.optionGroups.entries()) {
    const match = existingGroups.find((e) => e.kind === g.kind && !keptGroups.has(e.id));
    const groupId = match?.id ?? newId("grp");
    if (match) {
      if (match.nameEn !== g.name.en || match.nameAr !== g.name.ar || match.sort !== gi) ops.groupUpdates.push({ id: groupId, nameEn: g.name.en, nameAr: g.name.ar, sort: gi });
    } else ops.groupInserts.push({ id: groupId, productId, kind: g.kind, nameEn: g.name.en, nameAr: g.name.ar, sort: gi, minChoices: null, maxChoices: null });
    keptGroups.add(groupId);
    for (const [oi, o] of g.options.entries()) {
      const om = existingOptions.find((e) => e.groupId === groupId && e.nameEn.toLowerCase() === o.name.en.toLowerCase() && !keptOptions.has(e.id));
      if (om) {
        if (om.nameEn !== o.name.en || om.nameAr !== o.name.ar || om.price !== o.price || om.sort !== oi) ops.optionUpdates.push({ id: om.id, nameEn: o.name.en, nameAr: o.name.ar, price: o.price, sort: oi, before: om });
        keptOptions.add(om.id);
      } else {
        const id = newId("opt");
        ops.optionInserts.push({ id, groupId, nameEn: o.name.en, nameAr: o.name.ar, price: o.price, sort: oi, posRef: null });
        keptOptions.add(id);
      }
    }
  }
  if (removeMissing) {
    ops.optionDeletes = existingOptions.filter((o) => !keptOptions.has(o.id) && keptGroups.has(o.groupId));
    ops.groupDeletes = existingGroups.filter((g) => !keptGroups.has(g.id));
    // Options inside a removed group go with it; list them so the plan names them.
    const goneGroups = new Set(ops.groupDeletes.map((g) => g.id));
    ops.optionDeletes.push(...existingOptions.filter((o) => goneGroups.has(o.groupId)));
  }
  return ops;
}

interface Ops {
  catInserts: (typeof categories.$inferInsert)[];
  catRenames: { id: string; nameEn: string; nameAr: string; before: { nameEn: string; nameAr: string } }[];
  prodInserts: (typeof products.$inferInsert & { id: string })[];
  prodUpdates: { id: string; set: FieldValues; before: FieldValues }[];
  options: Map<string, OptionOps>;
  placeAdd: { categoryId: string; productId: string; sort: number }[];
  placeRemove: { categoryId: string; productId: string }[];
  placeSort: { categoryId: string; productId: string; sort: number }[];
  /** Categories whose placements change, so undo can put them back. */
  touchedCats: Set<string>;
  priceChanges: AcceptResult["priceChanges"];
}

const loc = (en: string, ar: string): Localized => ({ en, ar });

/** Work out the plan for a previewed import, and the writes that carry it out. Reads only. */
async function planFor(tx: Db, brandId: string, preview: ImportPreview, mode: ImportMode): Promise<{ plan: ImportPlan; ops: Ops }> {
  const ops: Ops = { catInserts: [], catRenames: [], prodInserts: [], prodUpdates: [], options: new Map(), placeAdd: [], placeRemove: [], placeSort: [], touchedCats: new Set(), priceChanges: [] };
  const plan: ImportPlan = {
    mode,
    dishes: { added: [], updated: [], unchanged: 0, skipped: [] },
    sections: { added: [], renamed: [] },
    placements: { added: [], removed: [], reordered: [] },
    options: { added: [], changed: [], removed: [] },
    branches: [],
    removals: 0,
  };

  const existingCats = await tx.select().from(categories).where(eq(categories.brandId, brandId));
  const existing = await tx.select().from(products).where(eq(products.brandId, brandId));
  const byKey = new Map(existing.filter((p) => p.importKey).map((p) => [p.importKey!, p]));
  const byId = new Map(existing.map((p) => [p.id, p]));

  // Which branches have each dish switched on: their drafts are the ones that change.
  const ids = existing.map((p) => p.id);
  const active = ids.length ? await tx.select({ productId: branchProducts.productId, branchId: branchProducts.branchId }).from(branchProducts).where(inArray(branchProducts.productId, ids)) : [];
  const branchesOf = new Map<string, string[]>();
  for (const a of active) branchesOf.set(a.productId, [...(branchesOf.get(a.productId) ?? []), a.branchId]);
  const on = (productId: string | undefined) => (productId ? (branchesOf.get(productId) ?? []) : []);
  const affected = new Set<string>();
  const touch = (list: string[]) => {
    for (const b of list) affected.add(b);
    return list;
  };

  // Sections.
  const catIds = new Map<string, string>();
  const catName = new Map<string, Localized>();
  let nextSort = Math.max(-1, ...existingCats.map((c) => c.sort)) + 1;
  for (const c of preview.categories) {
    const match = existingCats.find((e) => e.nameEn.toLowerCase() === c.key);
    if (match) {
      catIds.set(c.key, match.id);
      catName.set(c.key, loc(match.nameEn, match.nameAr));
      if (mode !== "update" && (match.nameEn !== c.name.en || match.nameAr !== c.name.ar)) {
        ops.catRenames.push({ id: match.id, nameEn: c.name.en, nameAr: c.name.ar, before: { nameEn: match.nameEn, nameAr: match.nameAr } });
        plan.sections.renamed.push({ from: loc(match.nameEn, match.nameAr), to: c.name });
        catName.set(c.key, c.name);
      }
    } else if (mode !== "update") {
      const id = newId("cat");
      ops.catInserts.push({ id, brandId, nameEn: c.name.en, nameAr: c.name.ar, sort: nextSort++ });
      plan.sections.added.push(c.name);
      catIds.set(c.key, id);
      catName.set(c.key, c.name);
    }
  }

  // Dishes and their options.
  const productIds = new Map<string, string>();
  const matched = preview.products.map((p) => byKey.get(p.importKey)).filter((m): m is NonNullable<typeof m> => !!m);
  const groups = matched.length ? await tx.select().from(optionGroups).where(inArray(optionGroups.productId, matched.map((m) => m.id))) : [];
  const opts = groups.length ? await tx.select().from(options).where(inArray(options.groupId, groups.map((g) => g.id))) : [];
  for (const p of preview.products) {
    const fields: FieldValues = { nameEn: p.name.en, nameAr: p.name.ar, descriptionEn: p.description.en, descriptionAr: p.description.ar, price: p.price };
    const match = byKey.get(p.importKey);
    if (!match) {
      if (mode === "update") {
        plan.dishes.skipped.push({ name: p.name, branches: [] });
        continue;
      }
      const id = newId("prd");
      ops.prodInserts.push({ id, brandId, importKey: p.importKey, ...fields });
      ops.options.set(id, optionOps(id, [], [], p, false));
      productIds.set(p.importKey, id);
      plan.dishes.added.push({ name: p.name, branches: [] });
      continue;
    }
    productIds.set(p.importKey, match.id);
    const changed = FIELDS.filter((k) => match[k] !== fields[k]);
    const name = loc(match.nameEn, match.nameAr);
    if (changed.length) {
      ops.prodUpdates.push({ id: match.id, set: fields, before: { nameEn: match.nameEn, nameAr: match.nameAr, descriptionEn: match.descriptionEn, descriptionAr: match.descriptionAr, price: match.price } });
      plan.dishes.updated.push({ name: p.name, branches: touch(on(match.id)), fields: changed, ...(changed.includes("price") ? { price: { from: match.price, to: p.price } } : {}) });
      if (changed.includes("price")) ops.priceChanges.push({ productId: match.id, name: p.name.en, from: match.price, to: p.price });
    } else plan.dishes.unchanged++;
    const myGroups = groups.filter((g) => g.productId === match.id);
    const myOpts = opts.filter((o) => myGroups.some((g) => g.id === o.groupId));
    const o = optionOps(match.id, myGroups, myOpts, p, mode === "replace");
    ops.options.set(match.id, o);
    const br = on(match.id);
    for (const x of o.optionInserts) plan.options.added.push({ dish: name, option: loc(x.nameEn, x.nameAr), to: x.price, branches: touch(br) });
    for (const x of o.optionUpdates) plan.options.changed.push({ dish: name, option: loc(x.nameEn, x.nameAr), from: x.before.price, to: x.price, branches: touch(br) });
    for (const x of o.optionDeletes) plan.options.removed.push({ dish: name, option: loc(x.nameEn, x.nameAr), branches: touch(br) });
  }

  // Placements. Merge only adds; replace also takes out what the sheet doesn't list and follows its order.
  if (mode !== "update") {
    const sheetCats = [...new Set(preview.products.flatMap((p) => p.placements.map((pl) => catIds.get(pl.categoryKey)!)))].filter(Boolean);
    const current = sheetCats.length ? await tx.select().from(placements).where(inArray(placements.categoryId, sheetCats)) : [];
    const keyOf = (c: string, p: string) => `${c}|${p}`;
    const have = new Map(current.map((pl) => [keyOf(pl.categoryId, pl.productId), pl]));
    const wanted = preview.products
      .flatMap((p) => p.placements.map((pl) => ({ categoryId: catIds.get(pl.categoryKey)!, productId: productIds.get(p.importKey)!, row: pl.row, categoryKey: pl.categoryKey, name: p.name })))
      .filter((w) => w.categoryId && w.productId)
      .sort((a, b) => a.row - b.row);
    const wantedKeys = new Set(wanted.map((w) => keyOf(w.categoryId, w.productId)));
    const endOf = new Map<string, number>();
    for (const pl of current) endOf.set(pl.categoryId, Math.max(endOf.get(pl.categoryId) ?? -1, pl.sort));
    for (const w of wanted) {
      if (have.has(keyOf(w.categoryId, w.productId))) continue;
      // Merge puts new placements after what the section already shows; replace re-sorts below.
      const sort = mode === "replace" ? w.row : (endOf.get(w.categoryId) ?? -1) + 1;
      endOf.set(w.categoryId, sort);
      ops.placeAdd.push({ categoryId: w.categoryId, productId: w.productId, sort });
      ops.touchedCats.add(w.categoryId);
      plan.placements.added.push({ section: catName.get(w.categoryKey)!, dish: w.name, branches: touch(on(byId.has(w.productId) ? w.productId : undefined)) });
    }
    if (mode === "replace") {
      const sectionOf = new Map([...catIds.entries()].map(([k, id]) => [id, catName.get(k)!]));
      for (const pl of current) {
        if (wantedKeys.has(keyOf(pl.categoryId, pl.productId))) continue;
        const prod = byId.get(pl.productId);
        ops.placeRemove.push({ categoryId: pl.categoryId, productId: pl.productId });
        ops.touchedCats.add(pl.categoryId);
        plan.placements.removed.push({ section: sectionOf.get(pl.categoryId)!, dish: prod ? loc(prod.nameEn, prod.nameAr) : loc("?", "?"), branches: touch(on(pl.productId)) });
      }
      // Dishes that stay follow the sheet's order; report a section only when its order really changes.
      const reordered = new Set<string>();
      for (const catId of sheetCats) {
        const before = current.filter((pl) => pl.categoryId === catId && wantedKeys.has(keyOf(pl.categoryId, pl.productId))).sort((a, b) => a.sort - b.sort).map((pl) => pl.productId);
        const after = wanted.filter((w) => w.categoryId === catId && have.has(keyOf(w.categoryId, w.productId))).map((w) => w.productId);
        if (before.join() !== after.join()) {
          reordered.add(catId);
          for (const pid of after) touch(on(pid));
        }
      }
      for (const w of wanted) {
        const h = have.get(keyOf(w.categoryId, w.productId));
        if (h && h.sort !== w.row) {
          ops.placeSort.push({ categoryId: w.categoryId, productId: w.productId, sort: w.row });
          ops.touchedCats.add(w.categoryId);
        }
      }
      plan.placements.reordered = [...reordered].map((id) => sectionOf.get(id)!);
    }
  }

  plan.removals = plan.placements.removed.length + plan.options.removed.length;
  if (affected.size) {
    const rows = await tx.select({ id: branches.id, nameEn: branches.nameEn, nameAr: branches.nameAr }).from(branches).where(inArray(branches.id, [...affected]));
    plan.branches = rows.map((b) => ({ id: b.id, name: loc(b.nameEn, b.nameAr) })).sort((a, b) => a.name.en.localeCompare(b.name.en));
  }
  return { plan, ops };
}

async function loadJob(db: Db, jobId: string) {
  const [job] = await db.select().from(importJobs).where(eq(importJobs.id, jobId));
  if (!job) throw new HTTPException(404, { message: "Import not found" });
  return job;
}

/** What accepting this import in this mode would change. Nothing is written. */
export async function importPlan(db: Db, jobId: string, mode: ImportMode): Promise<ImportPlan> {
  const job = await loadJob(db, jobId);
  if (job.status !== "previewed") throw new HTTPException(409, { message: `Import already ${job.status}` });
  return (await planFor(db, job.brandId, job.preview as ImportPreview, mode)).plan;
}

/**
 * What an accepted import changed, kept on the job so it can be undone. Only what the import
 * touched is recorded, so undoing it leaves every other edit alone.
 */
interface Applied {
  at: string;
  mode: ImportMode;
  createdProducts: string[];
  createdCategories: string[];
  products: { id: string; before: FieldValues }[];
  categories: { id: string; before: { nameEn: string; nameAr: string } }[];
  /** Every placement the touched sections had before, and right after the import (missing on older jobs). */
  placements: { categoryIds: string[]; before: { categoryId: string; productId: string; sort: number }[]; after?: { categoryId: string; productId: string; sort: number }[] };
  groups: { inserted: string[]; updated: GroupRow[]; deleted: GroupRow[] };
  options: { inserted: string[]; updated: OptionRow[]; deleted: OptionRow[] };
  /** Branch prices and availability of options the import removed (they go with the option). */
  branchOptionPrices: (typeof branchOptionPrices.$inferSelect)[];
  branchOptionAvailability: (typeof branchOptionAvailability.$inferSelect)[];
}

export interface AcceptOptions {
  mode?: ImportMode;
  /** Required when the plan takes placements or options out. */
  confirmRemovals?: boolean;
}

/**
 * Apply a previewed import to the brand's master catalog, in the chosen mode. Products are matched
 * by import key, so re-importing an updated sheet updates products in place: their ids, branch
 * activations and branch price overrides are untouched.
 */
export async function acceptImport(db: Db, jobId: string, by: AuditActor, opts: AcceptOptions = {}): Promise<AcceptResult> {
  const mode = opts.mode ?? "merge";
  return db.transaction(async (tx) => {
    const job = await loadJob(tx, jobId);
    if (job.status !== "previewed") throw new HTTPException(409, { message: `Import already ${job.status}` });
    const preview = job.preview as ImportPreview;
    const brandId = job.brandId;
    const { plan, ops } = await planFor(tx, brandId, preview, mode);
    if (plan.removals && !opts.confirmRemovals)
      throw new HTTPException(409, { message: `This import takes out ${plan.removals} placement${plan.removals === 1 ? "" : "s"} or option${plan.removals === 1 ? "" : "s"}. Review them and confirm to go ahead.` });

    const touchedCats = [...ops.touchedCats];
    const placementsBefore = touchedCats.length ? await tx.select().from(placements).where(inArray(placements.categoryId, touchedCats)) : [];
    const applied: Applied = {
      at: "",
      mode,
      createdProducts: ops.prodInserts.map((p) => p.id),
      createdCategories: ops.catInserts.map((c) => c.id!),
      products: ops.prodUpdates.map((u) => ({ id: u.id, before: u.before })),
      categories: ops.catRenames.map((r) => ({ id: r.id, before: r.before })),
      placements: { categoryIds: touchedCats, before: placementsBefore.map((p) => ({ categoryId: p.categoryId, productId: p.productId, sort: p.sort })) },
      groups: { inserted: [], updated: [], deleted: [] },
      options: { inserted: [], updated: [], deleted: [] },
      branchOptionPrices: [],
      branchOptionAvailability: [],
    };

    if (ops.catInserts.length) await tx.insert(categories).values(ops.catInserts);
    for (const r of ops.catRenames) await tx.update(categories).set({ nameEn: r.nameEn, nameAr: r.nameAr }).where(eq(categories.id, r.id));
    if (ops.prodInserts.length) await tx.insert(products).values(ops.prodInserts);
    for (const u of ops.prodUpdates) await tx.update(products).set({ ...u.set, updatedAt: new Date() }).where(eq(products.id, u.id));

    const deletedOptionIds = [...ops.options.values()].flatMap((o) => o.optionDeletes.map((d) => d.id));
    if (deletedOptionIds.length) {
      applied.branchOptionPrices = await tx.select().from(branchOptionPrices).where(inArray(branchOptionPrices.optionId, deletedOptionIds));
      applied.branchOptionAvailability = await tx.select().from(branchOptionAvailability).where(inArray(branchOptionAvailability.optionId, deletedOptionIds));
    }
    const groupsBefore = new Map<string, GroupRow>();
    const wantGroups = [...ops.options.values()].flatMap((o) => o.groupUpdates.map((g) => g.id));
    if (wantGroups.length) for (const g of await tx.select().from(optionGroups).where(inArray(optionGroups.id, wantGroups))) groupsBefore.set(g.id, g);
    for (const o of ops.options.values()) {
      for (const g of o.groupUpdates) {
        applied.groups.updated.push(groupsBefore.get(g.id)!);
        await tx.update(optionGroups).set({ nameEn: g.nameEn, nameAr: g.nameAr, sort: g.sort }).where(eq(optionGroups.id, g.id));
      }
      if (o.groupInserts.length) {
        await tx.insert(optionGroups).values(o.groupInserts);
        applied.groups.inserted.push(...o.groupInserts.map((g) => g.id));
      }
      for (const x of o.optionUpdates) {
        applied.options.updated.push(x.before);
        await tx.update(options).set({ nameEn: x.nameEn, nameAr: x.nameAr, price: x.price, sort: x.sort }).where(eq(options.id, x.id));
      }
      if (o.optionInserts.length) {
        await tx.insert(options).values(o.optionInserts);
        applied.options.inserted.push(...o.optionInserts.map((x) => x.id));
      }
      if (o.optionDeletes.length) {
        applied.options.deleted.push(...o.optionDeletes);
        await tx.delete(options).where(inArray(options.id, o.optionDeletes.map((x) => x.id)));
      }
      if (o.groupDeletes.length) {
        applied.groups.deleted.push(...o.groupDeletes);
        await tx.delete(optionGroups).where(inArray(optionGroups.id, o.groupDeletes.map((g) => g.id)));
      }
    }

    for (const r of ops.placeRemove) await tx.delete(placements).where(and(eq(placements.categoryId, r.categoryId), eq(placements.productId, r.productId)));
    for (const s of ops.placeSort) await tx.update(placements).set({ sort: s.sort }).where(and(eq(placements.categoryId, s.categoryId), eq(placements.productId, s.productId)));
    if (ops.placeAdd.length) await tx.insert(placements).values(ops.placeAdd);
    // What the touched sections hold now, so undo can tell whether someone changed them since.
    if (touchedCats.length) applied.placements.after = placementRows(await tx.select().from(placements).where(inArray(placements.categoryId, touchedCats)));

    applied.at = new Date().toISOString();
    const result: AcceptResult = {
      created: ops.prodInserts.length,
      updated: ops.prodUpdates.length,
      unchanged: plan.dishes.unchanged,
      categoriesCreated: ops.catInserts.length,
      priceChanges: ops.priceChanges,
      mode,
      placementsAdded: ops.placeAdd.length,
      placementsRemoved: ops.placeRemove.length,
      optionsRemoved: plan.options.removed.length,
      branches: plan.branches.length,
    };
    await tx.update(importJobs).set({ status: "accepted", preview: { ...preview, applied } }).where(eq(importJobs.id, jobId));
    await audit(tx, { ...by, action: "import.accept", entity: "brand", entityId: brandId, after: { jobId, ...result, priceChanges: result.priceChanges.length } });
    return result;
  });
}

const placementRows = (rows: { categoryId: string; productId: string; sort: number }[]) => rows.map((p) => ({ categoryId: p.categoryId, productId: p.productId, sort: p.sort }));

/**
 * Undo one accepted import: put back exactly what it changed (dishes, sections, placements and
 * options) and nothing else. Refused when a dish it touched was edited since, or a later import
 * changed the same brand, so undoing never throws away someone's later work.
 */
export async function undoImport(db: Db, jobId: string, by: AuditActor): Promise<{ ok: true; dishes: number; placements: number }> {
  return db.transaction(async (tx) => {
    const job = await loadJob(tx, jobId);
    const applied = (job.preview as ImportPreview & { applied?: Applied }).applied;
    if (job.status !== "accepted" || !applied) throw new HTTPException(409, { message: job.status === "undone" ? "This import was already undone" : "Only an accepted import can be undone" });
    const at = new Date(applied.at);

    const later = (await tx.select({ id: importJobs.id, preview: importJobs.preview }).from(importJobs).where(and(eq(importJobs.brandId, job.brandId), eq(importJobs.status, "accepted"), ne(importJobs.id, jobId)))).filter((j) => {
      const a = (j.preview as { applied?: Applied }).applied;
      return a && new Date(a.at) > at;
    });
    if (later.length) throw new HTTPException(409, { message: "A later import changed this catalog. Undo that one first." });

    const touchedIds = [...applied.createdProducts, ...applied.products.map((p) => p.id)];
    const edited = touchedIds.length ? (await tx.select({ id: products.id, nameEn: products.nameEn, updatedAt: products.updatedAt }).from(products).where(inArray(products.id, touchedIds))).filter((p) => p.updatedAt > at) : [];
    if (edited.length)
      throw new HTTPException(409, { message: `These dishes were edited after the import, so it can't be undone without losing that work: ${edited.map((p) => p.nameEn).join(", ")}.` });

    // Sections whose dishes or order changed after the import (a dish added or taken out, a reorder):
    // putting their placements back would quietly undo that work too.
    if (applied.placements.after && applied.placements.categoryIds.length) {
      const now = placementRows(await tx.select().from(placements).where(inArray(placements.categoryId, applied.placements.categoryIds)));
      const key = (p: { categoryId: string; productId: string; sort: number }) => `${p.productId}:${p.sort}`;
      const changed = applied.placements.categoryIds.filter((id) => {
        const a = applied.placements.after!.filter((p) => p.categoryId === id).map(key).sort().join();
        const b = now.filter((p) => p.categoryId === id).map(key).sort().join();
        return a !== b;
      });
      if (changed.length) {
        const names = (await tx.select({ nameEn: categories.nameEn, nameAr: categories.nameAr }).from(categories).where(inArray(categories.id, changed))).map((c) => c.nameEn || c.nameAr);
        throw new HTTPException(409, { message: `These sections were changed after the import, so it can't be undone without losing that work: ${names.join(", ")}.` });
      }
    }
    // Placements of the touched sections go back to exactly what they were.
    if (applied.placements.categoryIds.length) {
      await tx.delete(placements).where(inArray(placements.categoryId, applied.placements.categoryIds));
      const keep = applied.placements.before.filter((p) => !applied.createdProducts.includes(p.productId));
      if (keep.length) await tx.insert(placements).values(keep);
    }
    // Options: drop what it added, put back what it changed or removed (same ids, so branch prices still line up).
    if (applied.options.inserted.length) await tx.delete(options).where(inArray(options.id, applied.options.inserted));
    if (applied.groups.inserted.length) await tx.delete(optionGroups).where(inArray(optionGroups.id, applied.groups.inserted));
    if (applied.groups.deleted.length) await tx.insert(optionGroups).values(applied.groups.deleted);
    for (const g of applied.groups.updated) await tx.update(optionGroups).set({ nameEn: g.nameEn, nameAr: g.nameAr, sort: g.sort }).where(eq(optionGroups.id, g.id));
    if (applied.options.deleted.length) await tx.insert(options).values(applied.options.deleted);
    for (const o of applied.options.updated) await tx.update(options).set({ nameEn: o.nameEn, nameAr: o.nameAr, price: o.price, sort: o.sort }).where(eq(options.id, o.id));
    if (applied.branchOptionPrices.length) await tx.insert(branchOptionPrices).values(applied.branchOptionPrices).onConflictDoNothing();
    if (applied.branchOptionAvailability.length)
      await tx.insert(branchOptionAvailability).values(applied.branchOptionAvailability.map((r) => ({ ...r, updatedAt: new Date(r.updatedAt) }))).onConflictDoNothing();

    for (const p of applied.products) await tx.update(products).set({ ...p.before, updatedAt: new Date() }).where(eq(products.id, p.id));
    if (applied.createdProducts.length) await tx.delete(products).where(inArray(products.id, applied.createdProducts));
    for (const c of applied.categories) await tx.update(categories).set(c.before).where(eq(categories.id, c.id));
    if (applied.createdCategories.length) await tx.delete(categories).where(inArray(categories.id, applied.createdCategories));

    await tx.update(importJobs).set({ status: "undone" }).where(eq(importJobs.id, jobId));
    await audit(tx, { ...by, action: "import.undo", entity: "brand", entityId: job.brandId, after: { jobId, dishes: touchedIds.length } });
    return { ok: true as const, dishes: touchedIds.length, placements: applied.placements.categoryIds.length };
  });
}

/** The brand's most recent accepted sheet or PDF import that can still be undone, if any. */
export async function lastUndoableImport(db: Db, brandId: string) {
  const rows = await db.select({ id: importJobs.id, fileName: importJobs.fileName, preview: importJobs.preview }).from(importJobs).where(and(eq(importJobs.brandId, brandId), eq(importJobs.status, "accepted"), inArray(importJobs.kind, ["xlsx", "ai"])));
  const withAt = rows.flatMap((r) => {
    const a = (r.preview as { applied?: Applied }).applied;
    return a ? [{ id: r.id, fileName: r.fileName, at: a.at, mode: a.mode }] : [];
  });
  return withAt.sort((a, b) => b.at.localeCompare(a.at))[0] ?? null;
}
