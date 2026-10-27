import { normalizeArabic } from "./deyafa/match";
import { readDeyafaMenu, writeDeyafaPrices, type DeyafaMenu } from "./deyafa/deyafa";
import { FOODICS_PRICE_LIST, looksLikeFoodics, readFoodicsMenu, writeFoodicsPrices, type FoodicsMenu } from "./foodics/foodics";
import {
  readFoodicsCategories, readFoodicsModifierOptions, readFoodicsModifiers, readFoodicsPriceTags, readFoodicsProductModifiers, readFoodicsTagPrices, skuKey, unpackFoodics, writeFoodicsTagPrices,
  type FoodicsBundle, type FoodicsCategory, type FoodicsPriceFile, type FoodicsTagPrice,
} from "./foodics/files";
import { addFoodicsModifiers } from "./foodics/modifiers";

/**
 * Provider-neutral view of a POS menu export. Each POS (Deyafa now, Foodics next) has an adapter
 * that reads its file into this shape and writes prices back into the same file format, so the
 * catalog, matching and price logic never depend on one POS's columns.
 */

export type PosProvider = "deyafa" | "foodics";

export interface PosItem {
  /** The POS's own item code, stored as the dish's or option's posRef. */
  code: string;
  name: string;
  categoryCode: string;
  /** Choice categories this item offers (bread, sides, weights...), whose items become its options. */
  choiceCategories: string[];
  /** Guests must pick at least one option from those choices. */
  choiceRequired: boolean;
  /** Most options a guest picks; null when unlimited. */
  maxChoices: number | null;
  hidden: boolean;
  /** Filler rows the POS keeps to reserve a code ("Dont Make"). */
  placeholder: boolean;
  /** English name, when the POS keeps one apart from the Arabic name above. */
  nameEn?: string;
  /** How many to pick from each choice category, when the POS sets it per category (Foodics) rather than per item. */
  choiceRules?: Record<string, { min: number; max: number | null }>;
  /** Link to the item's photo, when the POS keeps one (Foodics). */
  imageUrl?: string;
}

/**
 * Choice categories the POS repeats with the same options ("1st Sandwich" … "6th Sandwich"), which the
 * person is asked to merge into one. Each option lists its copies, first copy first.
 */
export interface PosDuplicateSet {
  /** The first category's code; the merged category keeps it. */
  id: string;
  categoryCodes: string[];
  categoryNames: string[];
  /** Name for the merged category: the first one's, without its ordinal ("Sandwich"). */
  mergedName: string;
  mergedNameEn?: string;
  options: { name: string; nameEn?: string; codes: string[]; prices: (number | null)[] }[];
}

export interface PosMenu {
  provider: PosProvider;
  /** choice: the category's items are choices offered with other items (a Foodics modifier). */
  categories: { code: string; name: string; nameEn?: string; choice?: boolean }[];
  items: PosItem[];
  /** Price lists: one per branch and sales channel, as the POS names them. */
  priceLists: { id: string; name: string; allBranches?: boolean; channel?: string }[];
  /** Price of each item in each list, in major units (EGP), as the POS stores them. */
  prices: { listId: string; itemCode: string; price: number | null }[];
  /** Repeated choice categories to offer merging (Foodics). */
  duplicates?: PosDuplicateSet[];
  /** POS codes that stand for another code's item after a merge: alias → kept code. */
  aliases?: Record<string, string>;
}

export interface PosPriceChange {
  listId: string;
  itemCode: string;
  price: number;
}

export interface PosWriteResult {
  file: Uint8Array;
  /** The written file's name as uploaded, when the import held several files. */
  fileName?: string;
  written: PosPriceChange[];
  skipped: (PosPriceChange & { reason: string })[];
}

export interface PosAdapter {
  provider: PosProvider;
  /** Shown in the dashboard. */
  label: string;
  /** File extension of both the upload and the export, e.g. ".xls" or ".csv". */
  extension: string;
  contentType: string;
  /** How the import is stored when it isn't the uploaded file itself (Foodics keeps several files in one bundle). */
  stored?: { extension: string; contentType: string };
  /** Reads what was stored for an import: the file, or the bundle of files. */
  read(stored: Uint8Array): PosMenu;
  /** Files an export can write prices into, when the import holds several (Foodics); the first is the default. */
  priceFiles?: readonly string[];
  /** Writes prices into the stored import's price file (or the named one of priceFiles) and returns that file. */
  write(stored: Uint8Array, changes: PosPriceChange[], file?: string): PosWriteResult;
}

const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0);

export function deyafaToPosMenu(m: DeyafaMenu): PosMenu {
  return {
    provider: "deyafa",
    categories: m.categories,
    items: m.items.map((i) => {
      const sub = String(i.fields.sub_cat_code ?? "").trim();
      const max = num(i.fields.number_of_selected_items);
      return {
        code: i.code,
        name: i.name,
        categoryCode: i.categoryCode,
        choiceCategories: [...new Set([i.linkedCategory, num(i.fields.have_sub_cat) !== 0 ? sub : ""].filter((c): c is string => !!c))],
        choiceRequired: num(i.fields.must_cat) !== 0,
        // Deyafa writes 222 for "as many as they like".
        maxChoices: max > 0 && max < 100 ? max : null,
        hidden: i.hidden,
        placeholder: i.placeholder,
      };
    }),
    priceLists: m.priceLists,
    prices: m.prices,
  };
}

/**
 * Foodics' products export has no categories or choices filled in, and one price that every branch
 * charges. A "<dish> - Breadfast" product is Breadfast's price for that dish: it joins the dish's
 * item as a Breadfast price, or stands in for the dish when the file has no plain row for it.
 */
export function foodicsToPosMenu(m: FoodicsMenu, categories: FoodicsCategory[] = []): PosMenu {
  const categoryName = new Map(categories.map((c) => [c.reference, c.nameAr || c.nameEn]));
  const categoryNameEn = new Map(categories.filter((c) => c.nameEn).map((c) => [c.reference, c.nameEn]));
  const plainByName = new Map(m.products.filter((p) => !p.channel).map((p) => [p.nameEn.toLowerCase(), p]));
  const items: PosItem[] = [];
  const prices: PosMenu["prices"] = [];
  const channels = new Set<string>();
  for (const p of m.products) {
    if (p.channel) {
      channels.add(p.channel.id);
      const base = plainByName.get(p.channel.baseName.toLowerCase());
      prices.push({ listId: p.channel.id, itemCode: base?.id ?? p.id, price: p.price });
      if (base) continue;
    } else prices.push({ listId: FOODICS_PRICE_LIST, itemCode: p.id, price: p.price });
    const nameAr = p.channel ? p.channel.baseNameAr : p.nameAr;
    const nameEn = p.channel ? p.channel.baseName : p.nameEn;
    items.push({ code: p.id, name: nameAr || nameEn, nameEn, categoryCode: p.categoryRef, choiceCategories: [], choiceRequired: false, maxChoices: null, hidden: !p.active, placeholder: false, ...(p.image ? { imageUrl: p.image } : {}) });
  }
  return {
    provider: "foodics",
    categories: [...new Set(m.products.map((p) => p.categoryRef))].map((code) => ({ code, name: categoryName.get(code) ?? code, ...(categoryNameEn.has(code) ? { nameEn: categoryNameEn.get(code)! } : {}) })),
    items,
    priceLists: [
      { id: FOODICS_PRICE_LIST, name: "Foodics price", allBranches: true, channel: "dine_in" },
      ...[...channels].map((c) => ({ id: c, name: `Foodics ${c[0]!.toUpperCase()}${c.slice(1)} price`, allBranches: true, channel: c })),
    ],
    prices,
  };
}

/** Every file of a Foodics import as one menu: products and their prices, category names, modifiers as choices, and price tags as channel price lists. */
export function foodicsBundleToPosMenu(b: FoodicsBundle): PosMenu {
  const products = readFoodicsMenu(b.products!.data);
  let menu = foodicsToPosMenu(products, b.categories ? readFoodicsCategories(b.categories.data) : []);
  if (b.modifierOptions || b.productModifiers) {
    menu = addFoodicsModifiers(
      menu,
      products.products,
      b.modifiers ? readFoodicsModifiers(b.modifiers.data) : [],
      b.modifierOptions ? readFoodicsModifierOptions(b.modifierOptions.data) : [],
      b.productModifiers ? readFoodicsProductModifiers(b.productModifiers.data) : [],
    );
  }
  const tagPrices = [
    ...(b.priceTagProducts ? readFoodicsTagPrices(b.priceTagProducts.data, "priceTagProducts") : []),
    ...(b.priceTagOptions ? readFoodicsTagPrices(b.priceTagOptions.data, "priceTagOptions") : []),
  ];
  return tagPrices.length ? addFoodicsPriceTags(menu, foodicsSkus(b), b.priceTags ? readFoodicsPriceTags(b.priceTags.data) : [], tagPrices) : menu;
}

/** Each item code's Foodics SKU: products (a "- Breadfast" row's SKU stands for its plain dish too) and modifier options. */
function foodicsSkus(b: FoodicsBundle): Map<string, string> {
  const products = b.products ? readFoodicsMenu(b.products.data).products : [];
  const out = new Map<string, string>();
  // A "- Breadfast" row is its own item only when the file has no plain row for the dish.
  const plain = new Set(products.filter((p) => !p.channel).map((p) => p.nameEn.toLowerCase()));
  for (const p of products) if (p.sku && (!p.channel || !plain.has(p.channel.baseName.toLowerCase()))) out.set(p.id, p.sku);
  for (const o of b.modifierOptions ? readFoodicsModifierOptions(b.modifierOptions.data) : []) if (o.sku) out.set(o.id, o.sku);
  return out;
}

/**
 * A channel from a price tag's names: a known aggregator when one is named ("up-talabat", order tag
 * "Talabat"), else the tag's own name as a channel for the person to rename in the review.
 */
export function priceTagChannel(names: string[]): string {
  const guessed = guessChannel(names.join(" ").toLowerCase());
  if (guessed !== "dine_in") return guessed;
  return names.map((n) => n.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "")).find(Boolean)?.slice(0, 32) ?? "price_tag";
}

/** Price tags as price lists charged at every branch on their own channel, priced by SKU. */
function addFoodicsPriceTags(menu: PosMenu, skuOf: Map<string, string>, tags: { id: string; nameEn: string; nameAr: string; orderTag: string }[], rows: FoodicsTagPrice[]): PosMenu {
  const codeOfSku = new Map<string, string>();
  for (const [code, sku] of skuOf) codeOfSku.set(skuKey(sku), code);
  const known = new Map(tags.map((t) => [t.id, t]));
  for (const r of rows) if (!known.has(r.tagId)) known.set(r.tagId, { id: r.tagId, nameEn: r.tagName, nameAr: r.tagNameAr, orderTag: "" });
  const used = new Set(rows.map((r) => r.tagId));
  const prices = [...menu.prices];
  for (const r of rows) {
    const code = codeOfSku.get(skuKey(r.sku));
    if (code) prices.push({ listId: r.tagId, itemCode: code, price: r.price });
  }
  const lists = [...known.values()]
    .filter((t) => used.has(t.id))
    .map((t) => ({ id: t.id, name: `Foodics price tag: ${t.nameEn || t.nameAr}`, allBranches: true, channel: priceTagChannel([t.orderTag, t.nameEn, t.nameAr]) }));
  return { ...menu, priceLists: [...menu.priceLists, ...lists], prices };
}

const MISSING: Record<FoodicsPriceFile, string> = { products: "products", modifierOptions: "modifier options", priceTagProducts: "price tag products", priceTagOptions: "price tag modifier options" };

export const POS_ADAPTERS: Record<PosProvider, PosAdapter | null> = {
  deyafa: {
    provider: "deyafa",
    label: "Deyafa",
    extension: ".xls",
    contentType: "application/vnd.ms-excel",
    read: (file) => deyafaToPosMenu(readDeyafaMenu(file)),
    write: (original, changes) => writeDeyafaPrices(original, changes),
  },
  foodics: {
    provider: "foodics",
    label: "Foodics",
    extension: ".csv",
    contentType: "text/csv; charset=utf-8",
    stored: { extension: ".foodics", contentType: "application/octet-stream" },
    priceFiles: ["products", "modifierOptions", "priceTagProducts", "priceTagOptions"] satisfies FoodicsPriceFile[],
    read: (stored) => foodicsBundleToPosMenu(unpackFoodics(stored)),
    write: (stored, changes, file = "products") => {
      const bundle = unpackFoodics(stored);
      const kind = file as FoodicsPriceFile;
      const part = bundle[kind];
      if (!part) throw new Error(`The last Foodics import had no ${MISSING[kind]} file.`);
      if (kind === "priceTagProducts" || kind === "priceTagOptions") return { ...writeFoodicsTagPrices(part.data, kind, changes, foodicsSkus(bundle)), fileName: part.name };
      return { ...writeFoodicsPrices(part.data, changes), fileName: part.name };
    },
  },
};

/** Which POS a file came from, or null when it isn't a POS export we know. */
export function detectPos(file: Uint8Array, fileName: string): PosProvider | null {
  // Old Excel files start with the OLE compound file signature; Deyafa is the only POS exporting them so far.
  if (/\.xls$/i.test(fileName) && file[0] === 0xd0 && file[1] === 0xcf && file[2] === 0x11 && file[3] === 0xe0) return "deyafa";
  if (/\.csv$/i.test(fileName) && looksLikeFoodics(file)) return "foodics";
  return null;
}

/**
 * Guesses the sales channel from a price list's name. Deyafa names delivery lists after the app
 * ("طلبات سيخ مشوي الدقي" for Talabat, "بريد فاست ..." for Breadfast).
 */
export function guessChannel(listName: string): string {
  const n = normalizeArabic(listName);
  if (/طلبات|talabat/.test(n)) return "talabat";
  if (/بريد ?فاست|breadfast/.test(n)) return "breadfast";
  if (/كريم|careem/.test(n)) return "careem";
  if (/مرسول|mrsool/.test(n)) return "mrsool";
  return "dine_in";
}
