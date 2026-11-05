import { buildSnapshot, featureOn, fixedLanguage, GUEST_FEATURES, type BrandDesign, type BranchProductState, type CatalogProduct, type Localized, type SnapshotInput } from "@menu/core";
import type { Db } from "@menu/db";
import { getBranchWithBrand, loadBranchDesign, loadBranchMenus, loadBranchPromotions, loadBranchStates, loadCatalog, toBranchInfo, toBrandInfo } from "../catalog";
import { sha256 } from "../ids";

/** Everything a branch snapshot is built from. Stored with each publication so later edits can be compared to what is live. */
export type MenuSource = Omit<SnapshotInput, "publicationId" | "publishedAt">;

/**
 * Change categories, as in the permissions plan (section 5). Each has its own approval rule.
 *   price.master  master or option prices of products the branch sells
 *   price.branch  branch price overrides
 *   availability  sold out / hidden / back in stock
 *   catalog       names, descriptions, images, options, category names, brand details
 *   menu          which products the branch sells, placements and order, branch details, scheduled menus,
 *                 dish hours
 *   promotion     promotions added, ended or edited (targets, amount, priority, schedule), and offer
 *                 prices that move because a price under them changed
 *   promotion.zero_price  any of those where the offer may make a dish free
 *   branding      template, layout, colors, fonts, logo, banners and social links
 */
export const CHANGE_CATEGORIES = ["price.master", "price.branch", "availability", "catalog", "menu", "promotion", "promotion.zero_price", "branding"] as const;
export type ChangeCategory = (typeof CHANGE_CATEGORIES)[number];

export interface Change {
  category: ChangeCategory;
  /** Plain-language line shown to approvers, e.g. "Lamb Chops: branch price 299 → 310". */
  text: string;
  productId?: string;
  /** Follows from another change in this list (an offer price that moved because the price under it did), not an edit of its own. */
  calculated?: true;
}

export async function buildSource(db: Db, branchId: string): Promise<MenuSource | null> {
  const row = await getBranchWithBrand(db, branchId);
  if (!row) return null;
  const catalog = await loadCatalog(db, row.brand.id);
  const branchStates = (await loadBranchStates(db, branchId)).sort((a, b) => a.productId.localeCompare(b.productId));
  return {
    brand: { ...toBrandInfo(row.brand), ...(await loadBranchDesign(db, row.brand, branchId)) },
    branch: toBranchInfo(row.branch),
    categories: catalog.categories,
    products: catalog.products,
    branchStates,
    menus: await loadBranchMenus(db, branchId),
    promotions: await loadBranchPromotions(db, row.brand.id, branchId),
  };
}

/**
 * Hash of what needs approval. Availability is left out on purpose: sold-out changes go live on
 * their own, so they must not cancel an approval that is waiting on a price change.
 */
export async function approvalHash(source: MenuSource): Promise<string> {
  const { branchStates, ...rest } = source;
  return sha256(stableStringify({ ...rest, branchStates: branchStates.map(({ availability: _, optionAvailability: __, ...s }) => s) }));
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
  photo: p.photo ?? null,
  groups: p.optionGroups.map((g) => ({ id: g.id, kind: g.kind, name: g.name, min: g.min ?? null, max: g.max ?? null, options: g.options.map((o) => ({ id: o.id, name: o.name })) })),
});

/** Badges and dietary attributes, missing and empty alike. */
const tags = (p: CatalogProduct) => [p.badges ?? [], p.dietary ?? []];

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
    diffSchedules(out, null, draft);
    diffDesign(out, undefined, draft.brand.design);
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
  const { design: liveDesign, ...liveBrand } = live.brand;
  const { design: draftDesign, ...draftBrand } = draft.brand;
  if (!same(liveBrand, draftBrand)) out.push({ category: "catalog", text: "Brand details changed" });
  diffDesign(out, liveDesign, draftDesign);
  if (!same(live.branch, draft.branch)) out.push({ category: "menu", text: "Branch details changed" });
  diffSchedules(out, live, draft);
  return dedupe(out);
}

const promoLabel = (p: { kind: string; value: number }) => (p.kind === "percent_off" ? `${p.value}% off` : p.kind === "amount_off" ? `${money(p.value)} off` : `fixed price ${money(p.value)}`);

/** Scheduled menus and promotions, including offer prices that move because a price under them changed. */
function diffSchedules(out: Change[], live: MenuSource | null, draft: MenuSource) {
  const liveMenus = new Map((live?.menus ?? []).map((m) => [m.id, m]));
  const draftMenus = new Map((draft.menus ?? []).map((m) => [m.id, m]));
  for (const [id, m] of draftMenus) {
    const before = liveMenus.get(id);
    if (!before) out.push({ category: "menu", text: `Menu ${nameOf(m.name)} added${m.fallback ? " as the fallback" : ""}` });
    else if (!same(before, m)) out.push({ category: "menu", text: `Menu ${nameOf(m.name)}: schedule, priority or sections changed` });
  }
  for (const [id, m] of liveMenus) if (!draftMenus.has(id)) out.push({ category: "menu", text: `Menu ${nameOf(m.name)} removed` });

  const livePromos = new Map((live?.promotions ?? []).map((p) => [p.id, p]));
  const draftPromos = new Map((draft.promotions ?? []).map((p) => [p.id, p]));
  const reported = new Set<string>();
  for (const [id, p] of draftPromos) {
    const before = livePromos.get(id);
    if (before && same(before, p)) continue;
    reported.add(id);
    out.push({ category: "promotion", text: `Promotion ${nameOf(p.name)} ${before ? "changed" : "added"}: ${promoLabel(p)}, priority ${p.priority}` });
    if (p.allowZeroPrice) out.push({ category: "promotion.zero_price", text: `Promotion ${nameOf(p.name)} may make dishes free` });
  }
  for (const [id, p] of livePromos) if (!draftPromos.has(id)) {
    reported.add(id);
    out.push({ category: "promotion", text: `Promotion ${nameOf(p.name)} ended` });
  }

  // A promotion that didn't change can still give new prices when the price under it changed.
  if (!live || !draftPromos.size) return;
  const offersOf = (src: MenuSource) => buildSnapshot({ ...src, publicationId: "diff", publishedAt: new Date(0).toISOString() }).products;
  const [before, after] = [offersOf(live), offersOf(draft)];
  for (const [productId, p] of Object.entries(after)) {
    for (const o of p.offers ?? []) {
      if (reported.has(o.promotionId)) continue;
      const was = before[productId]?.offers?.find((x) => x.promotionId === o.promotionId);
      if (was && same({ b: was.base, o: was.options }, { b: o.base, o: o.options })) continue;
      const price = (x: typeof o | undefined) => (x ? money(x.base ?? Math.min(...Object.values(x.options))) : "none");
      out.push({ category: "promotion", text: `${nameOf(p.name)}: ${nameOf(o.name)} offer price ${price(was)} → ${price(o)}`, productId, calculated: true });
    }
  }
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
  if (!same(tags(lp), tags(p))) out.push({ category: "catalog", text: `${name}: badges or dietary tags changed`, productId: p.id });
  if (!same(lp.schedule ?? null, p.schedule ?? null)) out.push({ category: "menu", text: `${name}: ${p.schedule ? "hours set or changed" : "hours removed, now always on"}`, productId: p.id });
  if (before.availability !== s.availability) out.push({ category: "availability", text: `${name}: ${before.availability.replace("_", " ")} → ${s.availability.replace("_", " ")}`, productId: p.id });
  for (const g of p.optionGroups) for (const o of g.options) {
    const was = before.optionAvailability?.[o.id] ?? "available";
    const now = s.optionAvailability?.[o.id] ?? "available";
    if (was !== now) out.push({ category: "availability", text: `${name}, ${nameOf(o.name)}: ${was.replace("_", " ")} → ${now.replace("_", " ")}`, productId: p.id });
  }
}

const dedupe = (list: Change[]) => {
  const seen = new Set<string>();
  return list.filter((c) => (seen.has(c.text) ? false : (seen.add(c.text), true)));
};

/** The categories present in a list of changes, in a fixed order. */
export const categoriesOf = (changes: Change[]): ChangeCategory[] => CHANGE_CATEGORIES.filter((c) => changes.some((x) => x.category === c));

/** Branding changes, described for approvers. */
export function diffDesign(out: Change[], live: BrandDesign | undefined, draft: BrandDesign | undefined) {
  if (!draft || same(live, draft)) return;
  if (!live) {
    out.push({ category: "branding", text: `Design set: template ${draft.template}` });
    for (const b of draft.banners) out.push({ category: "branding", text: `Banner added: ${nameOf(b.headline)}` });
    return;
  }
  if (live.template !== draft.template || !same(live.layout, draft.layout)) out.push({ category: "branding", text: `Layout changed${live.template !== draft.template ? `: template ${live.template} → ${draft.template}` : ""}` });
  const lb = live.branding;
  const db = draft.branding;
  if (!same([lb.light, lb.dark, lb.colorScheme], [db.light, db.dark, db.colorScheme])) out.push({ category: "branding", text: "Colors changed" });
  if (!same(lb.fonts, db.fonts) || lb.typeScale !== db.typeScale) out.push({ category: "branding", text: `Fonts changed: ${db.fonts.display} / ${db.fonts.body}${db.fonts.displayAr || db.fonts.bodyAr ? ` (Arabic ${db.fonts.displayAr ?? db.fonts.display} / ${db.fonts.bodyAr ?? db.fonts.body})` : ""}, size ×${db.typeScale}` });
  if ((lb.headingScale ?? 1) !== (db.headingScale ?? 1) || (lb.lineHeight ?? "normal") !== (db.lineHeight ?? "normal")) out.push({ category: "branding", text: "Heading size or line height changed" });
  if ((lb.density ?? "balanced") !== (db.density ?? "balanced")) out.push({ category: "branding", text: `Menu density: ${db.density ?? "balanced"}` });
  if (!same(lb.components ?? {}, db.components ?? {})) out.push({ category: "branding", text: "Dish, section bar or sold-out styles changed" });
  if (!same([lb.radius, lb.buttonShape, lb.shadow, lb.background], [db.radius, db.buttonShape, db.shadow, db.background])) out.push({ category: "branding", text: "Shapes, shadows or background changed" });
  if (lb.logoUrl !== db.logoUrl) out.push({ category: "branding", text: db.logoUrl ? "Logo changed" : "Logo removed" });
  const la = lb.logo ?? {}, da = db.logo ?? {};
  if ((la.darkUrl ?? null) !== (da.darkUrl ?? null)) out.push({ category: "branding", text: da.darkUrl ? "Dark logo changed" : "Dark logo removed" });
  if ((la.iconUrl ?? null) !== (da.iconUrl ?? null)) out.push({ category: "branding", text: da.iconUrl ? "Icon changed" : "Icon removed" });
  if (!same([la.align, la.height, la.padding], [da.align, da.height, da.padding])) out.push({ category: "branding", text: "Logo size or position changed" });
  if ((la.branchSize ?? null) !== (da.branchSize ?? null) || !!la.branchBold !== !!da.branchBold) out.push({ category: "branding", text: "Branch name size changed" });
  if (!same(lb.sectionCovers, db.sectionCovers)) out.push({ category: "branding", text: "Section covers changed" });
  if (!same(lb.social, db.social)) out.push({ category: "branding", text: "Social links changed" });
  const flipped = GUEST_FEATURES.filter((f) => featureOn(live, f) !== featureOn(draft, f));
  if (flipped.length) out.push({ category: "branding", text: `Guest features: ${flipped.map((f) => `${FEATURE_NAMES[f]} ${featureOn(draft, f) ? "on" : "off"}`).join(", ")}` });
  if (fixedLanguage(live) !== fixedLanguage(draft)) {
    const to = fixedLanguage(draft);
    out.push({ category: "branding", text: to ? `Menu language set to ${to === "ar" ? "Arabic" : "English"}` : "Menu language follows the phone" });
  }
  if (!same(lb.links ?? {}, db.links ?? {})) out.push({ category: "branding", text: "Order or look of the contact links changed" });
  if (!same([lb.footer ?? {}, lb.note ?? null], [db.footer ?? {}, db.note ?? null])) out.push({ category: "branding", text: "Menu footer changed" });
  const liveBanners = new Map(live.banners.map((b) => [b.id, b]));
  const draftBanners = new Map(draft.banners.map((b) => [b.id, b]));
  for (const [id, b] of draftBanners) {
    const before = liveBanners.get(id);
    if (!before) out.push({ category: "branding", text: `Banner added: ${nameOf(b.headline)}` });
    else if (!same(before, b)) out.push({ category: "branding", text: `Banner changed: ${nameOf(b.headline)}` });
  }
  for (const [id, b] of liveBanners) if (!draftBanners.has(id)) out.push({ category: "branding", text: `Banner removed: ${nameOf(b.headline)}` });
}

const FEATURE_NAMES: Record<(typeof GUEST_FEATURES)[number], string> = { search: "search", order: "My Order", favorites: "favorites", diets: "diet filters", language: "language switch" };
