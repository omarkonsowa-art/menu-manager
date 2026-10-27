import { nameScore, nameTokens, normalizeArabic } from "./deyafa/match";
import type { PosDuplicateSet, PosMenu, PosProvider } from "./pos";
import type { PosMerges } from "./posMerge";

/**
 * Matches a POS menu export to a brand's catalog and works out the prices it carries for each
 * branch and channel. Nothing is written here: the result is the review the person accepts.
 */

/** Price list → branch and channel, as saved for the organization (unmapped lists have branchId null). */
export interface PosListMapping {
  listId: string;
  name: string;
  branchId: string | null;
  channel: string;
  /** The file's one price, charged at every branch (Foodics): not assigned to a branch. */
  allBranches?: boolean;
}

export interface CatalogOptionRef {
  id: string;
  groupId: string;
  /** Sizes carry the dish's whole price; choices and extras add to it. */
  kind: "size" | "choice" | "extra";
  nameEn: string;
  nameAr: string;
  price: number;
  posRef: string | null;
}

export interface CatalogDishRef {
  id: string;
  nameEn: string;
  nameAr: string;
  price: number | null;
  posRef: string | null;
  options: CatalogOptionRef[];
}

export interface PosTarget {
  productId: string;
  /** Set when the POS item is one of the dish's options (a size, choice or extra). */
  optionId?: string;
}

export interface PosItemMatch extends PosTarget {
  /** pos_ref: linked on an earlier import; name: same Arabic name; suggested: similar name, check it. */
  how: "pos_ref" | "name" | "suggested";
  score: number;
}

export interface PosPreviewItem {
  code: string;
  name: string;
  /** Set when the POS keeps English names (Foodics). */
  nameEn?: string;
  categoryCode: string;
  categoryName: string;
  categoryNameEn?: string;
  /** Link to the item's photo in the POS (Foodics). */
  imageUrl?: string;
  /** option: the item is a choice of other items (bread, sides, weights). */
  role: "dish" | "option";
  match: PosItemMatch | null;
  /** Closest catalog entries when there is no confident match. */
  suggestions: (PosTarget & { score: number })[];
  /** Minor units, by channel then branch id. */
  prices: Record<string, Record<string, number>>;
  /**
   * A dish with no match is added as a new dish on accept unless the person says otherwise. True
   * when nothing in the catalog looks like it; when something does, the person decides.
   */
  create?: boolean;
}

/** Prefix of a new dish's productId in newGroups: the dish is created from the item with this code on accept. */
export const NEW_DISH = "new:";

/** Choices a matched or new dish has in the POS but not in the catalog yet; accepting adds them. */
export interface PosNewGroup {
  itemCode: string;
  productId: string;
  categoryCode: string;
  nameAr: string;
  /** Set when the POS keeps English names (Foodics). */
  nameEn?: string;
  kind: "size" | "choice" | "extra";
  minChoices: number | null;
  maxChoices: number | null;
  options: { code: string; nameAr: string; nameEn?: string }[];
}

export interface PosImportPreview {
  kind: "pos";
  provider: PosProvider;
  lists: PosListMapping[];
  items: PosPreviewItem[];
  newGroups: PosNewGroup[];
  /** Brand dishes no POS item points to. */
  unmatchedProducts: { productId: string; nameEn: string; nameAr: string }[];
  stats: { items: number; matched: number; suggested: number; unmatched: number; lists: number };
  /** Repeated choice categories found in the file, and what the person decided about merging them. */
  duplicates?: PosDuplicateSet[];
  merges?: PosMerges;
  /** Codes merged into another code's option: alias → kept code. Saved on accept for exports. */
  aliases?: Record<string, string>;
}

const DINE_IN = "dine_in";
const SUGGEST_AT = 0.75;
const SHOW_AT = 0.34;
const toMinor = (p: number) => Math.round(p * 100);

export function buildPosPreview(menu: PosMenu, lists: PosListMapping[], brandBranchIds: string[], dishes: CatalogDishRef[]): PosImportPreview {
  const brandBranches = new Set(brandBranchIds);
  const mapped = new Map(lists.filter((l) => l.branchId && brandBranches.has(l.branchId)).map((l) => [l.listId, l]));
  const everywhere = new Map(lists.filter((l) => l.allBranches).map((l) => [l.listId, l.channel || DINE_IN]));
  const catName = new Map(menu.categories.map((c) => [c.code, c.name]));
  const catNameEn = new Map(menu.categories.filter((c) => c.nameEn).map((c) => [c.code, c.nameEn!]));

  // Items sold at this brand's branches, with their prices by channel and branch.
  const prices = new Map<string, Record<string, Record<string, number>>>();
  for (const p of menu.prices) {
    if (p.price === null) continue;
    const l = mapped.get(p.listId);
    // A price every branch charges counts as each branch's price on the list's channel.
    const ch = everywhere.get(p.listId);
    const at = ch ? brandBranchIds.map((b) => [b, ch] as const) : l ? [[l.branchId!, l.channel] as const] : [];
    if (!at.length) continue;
    const byChannel = prices.get(p.itemCode) ?? {};
    for (const [branchId, channel] of at) (byChannel[channel] ??= {})[branchId] = toMinor(p.price);
    prices.set(p.itemCode, byChannel);
  }
  const items = menu.items.filter((i) => prices.has(i.code) && !i.placeholder);
  const choiceCats = posChoiceCategories(menu);

  const byRef = new Map<string, PosTarget>();
  for (const d of dishes) {
    if (d.posRef) byRef.set(d.posRef, { productId: d.id });
    for (const o of d.options) if (o.posRef) byRef.set(o.posRef, { productId: d.id, optionId: o.id });
  }
  const dishTokens = new Map(dishes.map((d) => [d.id, nameTokens(d.nameAr)]));
  const optionTokens = new Map(dishes.flatMap((d) => d.options.map((o) => [o.id, nameTokens(`${d.nameAr} ${o.nameAr}`)] as const)));
  const dishByName = new Map<string, CatalogDishRef[]>();
  for (const d of dishes) {
    const k = normalizeArabic(d.nameAr);
    if (k) dishByName.set(k, [...(dishByName.get(k) ?? []), d]);
  }
  const dishById = new Map(dishes.map((d) => [d.id, d]));
  const optionKind = new Map(dishes.flatMap((d) => d.options.map((o) => [o.id, o.kind] as const)));
  const taken = new Set<string>();
  const key = (t: PosTarget) => t.optionId ?? t.productId;

  const out: PosPreviewItem[] = items.map((i) => ({
    code: i.code,
    name: i.name,
    ...(i.nameEn ? { nameEn: i.nameEn } : {}),
    categoryCode: i.categoryCode,
    categoryName: catName.get(i.categoryCode) ?? "",
    ...(catNameEn.has(i.categoryCode) ? { categoryNameEn: catNameEn.get(i.categoryCode)! } : {}),
    ...(i.imageUrl ? { imageUrl: i.imageUrl } : {}),
    role: choiceCats.has(i.categoryCode) ? "option" : "dish",
    match: null,
    suggestions: [],
    prices: prices.get(i.code)!,
  }));
  const claim = (it: PosPreviewItem, t: PosTarget, how: PosItemMatch["how"], score: number) => {
    it.match = { ...t, how, score };
    taken.add(key(t));
  };

  // 1. Links kept from earlier imports.
  for (const it of out) {
    const t = byRef.get(it.code);
    if (t && dishById.has(t.productId)) claim(it, t, "pos_ref", 1);
  }
  // 2. Dishes with exactly the same Arabic name.
  for (const it of out) {
    if (it.match || it.role !== "dish") continue;
    const same = (dishByName.get(normalizeArabic(it.name)) ?? []).filter((d) => !taken.has(d.id));
    if (same.length === 1) claim(it, { productId: same[0]!.id }, "name", 1);
  }
  // Similar names, best first so the closest item gets each dish.
  const suggest = (role: PosPreviewItem["role"]) => {
    const candidates: { it: PosPreviewItem; t: PosTarget; score: number }[] = [];
    for (const it of out) {
      if (it.match || it.role !== role) continue;
      const tok = nameTokens(it.name);
      const scored: (PosTarget & { score: number })[] = [];
      for (const d of dishes) {
        scored.push({ productId: d.id, score: nameScore(tok, dishTokens.get(d.id)!) });
        for (const o of d.options) {
          const s = nameScore(tok, optionTokens.get(o.id)!);
          if (s >= SHOW_AT) scored.push({ productId: d.id, optionId: o.id, score: s });
        }
      }
      it.suggestions = scored.filter((s) => s.score >= SHOW_AT && !taken.has(key(s))).sort((a, b) => b.score - a.score).slice(0, 3);
      const [best, next] = it.suggestions;
      // A dish sold on its own is only taken for a dish or a size without asking; a choice or extra is a person's call.
      const plain = (x: PosTarget) => !x.optionId || role === "option" || optionKind.get(x.optionId) === "size";
      if (best && plain(best) && best.score >= SUGGEST_AT && (!next || next.score < best.score)) candidates.push({ it, t: best, score: best.score });
    }
    for (const c of candidates.sort((a, b) => b.score - a.score)) {
      if (!taken.has(key(c.t))) claim(c.it, { productId: c.t.productId, ...(c.t.optionId ? { optionId: c.t.optionId } : {}) }, "suggested", c.score);
    }
  };
  // 3. Dishes with similar names.
  suggest("dish");
  // 4. Options: look among the options of the dishes that offer them, then anywhere by similar name.
  const parentsOf = new Map<string, string[]>();
  for (const i of items) {
    const m = out.find((o) => o.code === i.code)!.match;
    if (!m || m.optionId) continue;
    for (const c of i.choiceCategories) parentsOf.set(c, [...(parentsOf.get(c) ?? []), m.productId]);
  }
  const itemByCode = new Map(items.map((i) => [i.code, i]));
  for (const it of out) {
    if (it.match || it.role !== "option") continue;
    const parents = parentsOf.get(itemByCode.get(it.code)!.categoryCode) ?? [];
    const n = normalizeArabic(it.name);
    const found = parents.flatMap((pid) => dishById.get(pid)!.options.filter((o) => !taken.has(o.id) && normalizeArabic(o.nameAr) === n).map((o) => ({ productId: pid, optionId: o.id })));
    if (found.length === 1) claim(it, found[0]!, "name", 1);
  }
  suggest("option");

  // Dishes the catalog doesn't have: added on accept, unless something similar is here and the person should pick.
  for (const it of out) if (!it.match && it.role === "dish") it.create = !it.suggestions.length && !itemByCode.get(it.code)!.hidden;

  // Choices the POS gives a matched or new dish that the catalog dish doesn't have yet.
  const newGroups: PosNewGroup[] = [];
  for (const it of out) {
    const m = it.match;
    if (it.role !== "dish" || m?.optionId) continue;
    const dish = m ? dishById.get(m.productId)! : { id: `${NEW_DISH}${it.code}`, options: [] as CatalogOptionRef[] };
    for (const cat of itemByCode.get(it.code)!.choiceCategories) {
      const opts = out.filter((o) => itemByCode.get(o.code)!.categoryCode === cat);
      // A single forced choice ("خبز") tells the guest nothing.
      if (opts.length < 2) continue;
      // A dish that already has options keeps them; its POS options are matched to them one by one instead.
      if (dish.options.length || opts.some((o) => o.match?.productId === dish.id && o.match.optionId)) continue;
      const name = catName.get(cat) ?? "";
      const src = itemByCode.get(it.code)!;
      // Foodics sets how many to pick per choice; Deyafa per item.
      const rule = src.choiceRules?.[cat];
      const required = rule ? rule.min > 0 : src.choiceRequired;
      const priced = opts.some((o) => Object.values(o.prices.dine_in ?? {}).some((p) => p > 0));
      const kind = /^اوزان/.test(normalizeArabic(name)) ? "size" : priced && !required ? "extra" : "choice";
      const nameEn = catNameEn.get(cat);
      newGroups.push({
        itemCode: it.code,
        productId: dish.id,
        categoryCode: cat,
        nameAr: name.replace(/^\s*(اختيارات|اختيار|اختار)\s+/, "").trim() || name,
        ...(nameEn ? { nameEn } : {}),
        kind,
        minChoices: kind === "size" ? null : rule ? rule.min : required ? 1 : 0,
        maxChoices: kind === "size" ? null : rule ? rule.max : src.maxChoices,
        options: opts.map((o) => {
          const en = itemByCode.get(o.code)!.nameEn;
          return { code: o.code, nameAr: o.name, ...(en ? { nameEn: en } : {}) };
        }),
      });
    }
  }

  const linked = new Set(out.filter((o) => o.match).map((o) => o.match!.productId));
  const matched = out.filter((o) => o.match && o.match.how !== "suggested").length;
  const suggested = out.filter((o) => o.match?.how === "suggested").length;
  return {
    kind: "pos",
    provider: menu.provider,
    lists,
    items: out,
    newGroups,
    unmatchedProducts: dishes.filter((d) => !linked.has(d.id)).map((d) => ({ productId: d.id, nameEn: d.nameEn, nameAr: d.nameAr })),
    stats: { items: out.length, matched, suggested, unmatched: out.length - matched - suggested, lists: mapped.size + (brandBranchIds.length ? everywhere.size : 0) },
    ...(menu.aliases && Object.keys(menu.aliases).length ? { aliases: menu.aliases } : {}),
  };
}

/** Categories whose items are choices of other items (bread, sides, weights): their items are options, not dishes. */
export function posChoiceCategories(menu: PosMenu): Set<string> {
  return new Set([...menu.items.filter((i) => !i.placeholder).flatMap((i) => i.choiceCategories), ...menu.categories.filter((c) => c.choice).map((c) => c.code)]);
}

/**
 * True when a POS item sold on its own ("آيس ماتشا فانيليا") stands for a choice or extra of a dish
 * ("Iced Matcha" with "Vanilla"): the POS price is then the dish's price plus the option's.
 */
export const combinedPrice = (role: "dish" | "option", optionKind: CatalogOptionRef["kind"] | undefined) => role === "dish" && !!optionKind && optionKind !== "size";

/** Most common value; ties go to the lowest, so a branch charging more never sets the master price. */
export function commonPrice(values: number[]): number | null {
  if (!values.length) return null;
  const n = new Map<number, number>();
  for (const v of values) n.set(v, (n.get(v) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0];
}
