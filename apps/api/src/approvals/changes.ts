import type { BranchProductState, CatalogProduct, Localized, SnapshotInput } from "@menu/core";
import type { Db } from "@menu/db";
import { getBranchWithBrand, loadBranchStates, loadCatalog, toBranchInfo, toBrandInfo } from "../catalog";
import { sha256 } from "../ids";

/** Everything a branch snapshot is built from. Stored with each publication so later edits can be compared to what is live. */
export type MenuSource = Omit<SnapshotInput, "publicationId" | "publishedAt">;

/**
 * Change categories, as in the permissions plan (section 5). Each has its own approval rule.
 *   price.master  master or option prices of products the branch sells
 *   price.branch  branch price overrides
 *   availability  sold out / hidden / back in stock
 *   catalog       names, descriptions, images, options, category names, brand details
 *   menu          which products the branch sells, placements and order, branch details
 */
export const CHANGE_CATEGORIES = ["price.master", "price.branch", "availability", "catalog", "menu"] as const;
export type ChangeCategory = (typeof CHANGE_CATEGORIES)[number];

export interface Change {
  category: ChangeCategory;
  /** Plain-language line shown to approvers, e.g. "Lamb Chops: branch price 299 → 310". */
  text: string;
  productId?: string;
}

export async function buildSource(db: Db, branchId: string): Promise<MenuSource | null> {
  const row = await getBranchWithBrand(db, branchId);
  if (!row) return null;
  const catalog = await loadCatalog(db, row.brand.id);
  const branchStates = (await loadBranchStates(db, branchId)).sort((a, b) => a.productId.localeCompare(b.productId));
  return { brand: toBrandInfo(row.brand), branch: toBranchInfo(row.branch), categories: catalog.categories, products: catalog.products, branchStates };
}

/**
 * Hash of what needs approval. Availability is left out on purpose: sold-out changes go live on
 * their own, so they must not cancel an approval that is waiting on a price change.
 */
export async function approvalHash(source: MenuSource): Promise<string> {
  const { branchStates, ...rest } = source;
  return sha256(stableStringify({ ...rest, branchStates: branchStates.map(({ availability: _, ...s }) => s) }));
}

const money = (minor: number | null | undefined) => (minor == null ? "no price" : (minor / 100).toFixed(minor % 100 ? 2 : 0));
const nameOf = (n: Localized) => n.en || n.ar;
/** JSON with object keys sorted. Sources come back from Postgres jsonb with keys reordered, so plain JSON.stringify can't compare them. */
export const stableStringify = (v: unknown): string =>
  JSON.stringify(v, (_, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

/** Content of a product apart from prices: what catalog approval covers. */
const content = (p: CatalogProduct) => ({
  name: p.name,
  description: p.description,
  imageUrl: p.imageUrl,
  groups: p.optionGroups.map((g) => ({ id: g.id, kind: g.kind, name: g.name, options: g.options.map((o) => ({ id: o.id, name: o.name })) })),
});

/**
 * What changed between the live menu and the draft, limited to what this branch's guests would see.
 * With no live baseline (first publish, or a publication from before changes were tracked), every
 * product the branch sells counts as new.
 */
export function diffSources(live: MenuSource | null, draft: MenuSource): Change[] {
  const out: Change[] = [];
  const draftProducts = new Map(draft.products.map((p) => [p.id, p]));
  const draftStates = new Map(draft.branchStates.map((s) => [s.productId, s]));

  if (!live) {
    for (const s of draft.branchStates) {
      const p = draftProducts.get(s.productId);
      if (p) out.push({ category: "menu", text: `${nameOf(p.name)}: added to the menu at ${money(s.priceOverride ?? p.price)}`, productId: p.id });
    }
    if (draft.branchStates.some((s) => s.priceOverride != null || Object.keys(s.optionPriceOverrides).length)) out.push({ category: "price.branch", text: "Branch prices set for the first publication" });
    if (draft.branchStates.length) out.push({ category: "price.master", text: "Master prices published to this branch for the first time" });
    return out;
  }

  const liveProducts = new Map(live.products.map((p) => [p.id, p]));
  const liveStates = new Map(live.branchStates.map((s) => [s.productId, s]));

  for (const [id, s] of draftStates) {
    const p = draftProducts.get(id);
    if (!p) continue;
    const before = liveStates.get(id);
    const lp = liveProducts.get(id);
    if (!before || !lp) {
      out.push({ category: "menu", text: `${nameOf(p.name)}: added to the menu at ${money(s.priceOverride ?? p.price)}`, productId: id });
      continue;
    }
    diffProduct(out, lp, p, before, s);
  }
  for (const [id] of liveStates) {
    if (draftStates.has(id)) continue;
    const lp = liveProducts.get(id) ?? draftProducts.get(id);
    out.push({ category: "menu", text: `${lp ? nameOf(lp.name) : id}: removed from the menu`, productId: id });
  }

  // Categories: names are catalog content; which products sit where, and in what order, is menu.
  const active = (ids: string[], states: Map<string, BranchProductState>) => ids.filter((x) => states.has(x));
  const liveCats = new Map(live.categories.map((c) => [c.id, c]));
  for (const c of draft.categories) {
    const lc = liveCats.get(c.id);
    if (lc && !same(lc.name, c.name)) out.push({ category: "catalog", text: `Section renamed: ${nameOf(lc.name)} → ${nameOf(c.name)}` });
    if (!same(lc ? active(lc.productIds, liveStates) : [], active(c.productIds, draftStates))) out.push({ category: "menu", text: `Section ${nameOf(c.name)}: dishes or order changed` });
  }
  if (!same(live.categories.map((c) => c.id), draft.categories.map((c) => c.id))) out.push({ category: "menu", text: "Sections added, removed or reordered" });
  if (!same(live.brand, draft.brand)) out.push({ category: "catalog", text: "Brand details changed" });
  if (!same(live.branch, draft.branch)) out.push({ category: "menu", text: "Branch details changed" });
  return dedupe(out);
}

function diffProduct(out: Change[], lp: CatalogProduct, p: CatalogProduct, before: BranchProductState, s: BranchProductState) {
  const name = nameOf(p.name);
  if (lp.price !== p.price) out.push({ category: "price.master", text: `${name}: master price ${money(lp.price)} → ${money(p.price)}`, productId: p.id });
  const liveOptionPrices = new Map(lp.optionGroups.flatMap((g) => g.options.map((o) => [o.id, o] as const)));
  for (const g of p.optionGroups) {
    for (const o of g.options) {
      const lo = liveOptionPrices.get(o.id);
      if (lo && lo.price !== o.price) out.push({ category: "price.master", text: `${name}, ${nameOf(o.name)}: master price ${money(lo.price)} → ${money(o.price)}`, productId: p.id });
      const was = before.optionPriceOverrides[o.id];
      const now = s.optionPriceOverrides[o.id];
      if (was !== now) out.push({ category: "price.branch", text: `${name}, ${nameOf(o.name)}: branch price ${was == null ? "master" : money(was)} → ${now == null ? "master" : money(now)}`, productId: p.id });
    }
  }
  if (before.priceOverride !== s.priceOverride) {
    out.push({ category: "price.branch", text: `${name}: branch price ${before.priceOverride == null ? `master (${money(p.price)})` : money(before.priceOverride)} → ${s.priceOverride == null ? `master (${money(p.price)})` : money(s.priceOverride)}`, productId: p.id });
  }
  if (!same(content(lp), content(p))) out.push({ category: "catalog", text: `${name}: name, description, image or options changed`, productId: p.id });
  if (before.availability !== s.availability) out.push({ category: "availability", text: `${name}: ${before.availability.replace("_", " ")} → ${s.availability.replace("_", " ")}`, productId: p.id });
}

const dedupe = (list: Change[]) => {
  const seen = new Set<string>();
  return list.filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)));
};

/** The categories present in a list of changes, in a fixed order. */
export const categoriesOf = (changes: Change[]): ChangeCategory[] => CHANGE_CATEGORIES.filter((c) => changes.some((x) => x.category === c));
