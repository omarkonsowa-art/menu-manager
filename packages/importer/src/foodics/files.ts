import { looksLikeFoodics, records, table } from "./foodics";

/**
 * Foodics exports a menu as several CSV files: products (with prices), categories, modifiers (choice
 * groups), modifier options (the choices, with prices) and product modifiers (which groups each
 * product offers, and how many to pick), and optionally price tags (an aggregator's own prices, such
 * as Talabat's) with their product and modifier option prices. An import takes them together as one
 * bundle; only the products file is required. Combos have no export: they are dishes with choice groups here.
 */
export type FoodicsFileKind = "products" | "categories" | "modifiers" | "modifierOptions" | "productModifiers" | "priceTags" | "priceTagProducts" | "priceTagOptions";
export const FOODICS_FILE_KINDS: FoodicsFileKind[] = ["products", "categories", "modifiers", "modifierOptions", "productModifiers", "priceTags", "priceTagProducts", "priceTagOptions"];

/** The files whose prices an export writes back. */
export const FOODICS_PRICE_FILES = ["products", "modifierOptions", "priceTagProducts", "priceTagOptions"] as const satisfies FoodicsFileKind[];
export type FoodicsPriceFile = (typeof FOODICS_PRICE_FILES)[number];

/** Columns each export must have, and what to call it in an error. */
const SHAPE: Record<FoodicsFileKind, { required: string[]; what: string }> = {
  products: { required: ["id", "name", "price"], what: "a Foodics products export" },
  categories: { required: ["id", "name", "reference"], what: "a Foodics categories export" },
  modifiers: { required: ["id", "name"], what: "a Foodics modifiers export" },
  modifierOptions: { required: ["id", "modifier_name", "name", "price"], what: "a Foodics modifier options export" },
  productModifiers: { required: ["product_sku", "modifier_name"], what: "a Foodics product modifiers export" },
  priceTags: { required: ["id", "name"], what: "a Foodics price tags export" },
  priceTagProducts: { required: ["price_tag_id", "product_sku", "price"], what: "a Foodics price tag products export" },
  priceTagOptions: { required: ["price_tag_id", "modifier_option_sku", "price"], what: "a Foodics price tag modifier options export" },
};

/** A price tag: prices an aggregator (Talabat, Breadfast…) charges instead of the products' own. */
export interface FoodicsPriceTag {
  id: string;
  nameEn: string;
  nameAr: string;
  /** The order tag it applies to, e.g. "Talabat". */
  orderTag: string;
}

/** One product's or modifier option's price under a price tag, by its SKU. */
export interface FoodicsTagPrice {
  tagId: string;
  tagName: string;
  tagNameAr: string;
  sku: string;
  price: number | null;
}

/** A modifier (choice group). Options and product links name it by reference when it has one, else by name. */
export interface FoodicsModifier {
  id: string;
  reference: string;
  nameEn: string;
  nameAr: string;
}

export interface FoodicsModifierOption {
  id: string;
  modifierReference: string;
  modifierName: string;
  modifierNameAr: string;
  nameEn: string;
  nameAr: string;
  sku: string;
  price: number | null;
  active: boolean;
}

export interface FoodicsCategory {
  id: string;
  nameEn: string;
  nameAr: string;
  /** What products' category_reference points to. */
  reference: string;
}

/** A modifier group offered with a product, and its rules. The group's options are in another export. */
export interface FoodicsProductModifier {
  productSku: string;
  productName: string;
  modifierName: string;
  modifierNameAr: string;
  /** Often empty: Foodics only fills it when the modifier was given a reference. */
  modifierReference: string;
  min: number;
  /** null when unlimited. */
  max: number | null;
  free: number;
  /** SKUs of the options picked unless the guest changes them. */
  defaults: string[];
  /** Each option at most once. */
  unique: boolean;
}

const header = (file: Uint8Array) => {
  try {
    // Not fatal: the first 4 KB may end inside a multi-byte character.
    const first = new TextDecoder().decode(file.subarray(0, 4096)).split(/\r?\n/, 1)[0]!.replace("﻿", "");
    return first.split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
  } catch {
    return [];
  }
};

/** Which Foodics export a file is, from its columns. */
export function foodicsFileKind(file: Uint8Array): FoodicsFileKind | null {
  if (looksLikeFoodics(file)) return "products";
  const cols = header(file);
  const has = (...c: string[]) => c.every((x) => cols.includes(x));
  if (has("product_sku", "modifier_name", "minimum_options", "maximum_options")) return "productModifiers";
  if (has("id", "modifier_name", "name", "sku", "price")) return "modifierOptions";
  if (has("price_tag_id", "product_sku", "price")) return "priceTagProducts";
  if (has("price_tag_id", "modifier_option_sku", "price")) return "priceTagOptions";
  if (cols.includes("price")) return null;
  if (has("id", "name", "order_tag_name")) return "priceTags";
  // Categories and modifiers share id, name, name_localized and reference; only categories have an image.
  if (has("id", "name", "reference", "image")) return "categories";
  if (has("id", "name", "reference")) return "modifiers";
  return null;
}

/** Checks a file has the columns of the export it was given as; throws a readable error when not. */
export function checkFoodicsFile(kind: FoodicsFileKind, file: Uint8Array) {
  records(file, SHAPE[kind].required, SHAPE[kind].what);
}

/** What each export is called on the Import page, for errors that name the slot. */
export const FOODICS_FILE_LABELS: Record<FoodicsFileKind, string> = {
  products: "Products",
  categories: "Categories",
  modifiers: "Modifiers",
  modifierOptions: "Modifier options",
  productModifiers: "Product modifiers",
  priceTags: "Price tags",
  priceTagProducts: "Price tag products",
  priceTagOptions: "Price tag modifier options",
};

/** One file that can't be used, and why, so the page can show it next to its slot. */
export interface FoodicsFileProblem {
  /** The slot it was uploaded in; missing when it came without one. */
  slot?: FoodicsFileKind;
  fileName: string;
  /** The columns the slot's export needs that the file lacks. */
  missing?: string[];
  /** The export the file looks like instead, from its columns. */
  looksLike?: FoodicsFileKind | null;
  /** Another file of the same kind was uploaded too. */
  sameAs?: string;
  message: string;
}

/** Every file of an upload that can't be used, each naming its slot and file. */
export class FoodicsFilesError extends Error {
  constructor(readonly problems: FoodicsFileProblem[]) {
    super(problems.map((p) => p.message).join(" "));
  }
}

/** Foodics SKUs are written "sk-1136-2", but some rows lose the prefix ("1136-2"). */
export const skuKey = (sku: string) => sku.trim().toLowerCase().replace(/^sk-/, "");

/** How options and product links name a modifier: its reference when it has one, else its name. */
export const modifierKey = (reference: string, name: string) => (reference.trim() ? `ref:${reference.trim().toLowerCase()}` : `name:${name.trim().toLowerCase()}`);

export function readFoodicsModifiers(file: Uint8Array): FoodicsModifier[] {
  return records(file, SHAPE.modifiers.required, SHAPE.modifiers.what)
    .filter((r) => r.id)
    .map((r) => ({ id: r.id!, reference: r.reference ?? "", nameEn: r.name ?? "", nameAr: r.name_localized ?? "" }));
}

export function readFoodicsModifierOptions(file: Uint8Array): FoodicsModifierOption[] {
  return records(file, SHAPE.modifierOptions.required, SHAPE.modifierOptions.what)
    .filter((r) => r.id && r.modifier_name)
    .map((r) => {
      const n = Number(r.price);
      return {
        id: r.id!,
        modifierReference: r.modifier_reference ?? "",
        modifierName: r.modifier_name!,
        modifierNameAr: r.modifier_name_localized ?? "",
        nameEn: r.name ?? "",
        nameAr: r.name_localized ?? "",
        sku: r.sku ?? "",
        price: r.price && Number.isFinite(n) && n >= 0 ? n : null,
        active: !/^(no|false|0)$/i.test(r.is_active ?? ""),
      };
    });
}

export function readFoodicsCategories(file: Uint8Array): FoodicsCategory[] {
  return records(file, SHAPE.categories.required, SHAPE.categories.what)
    .filter((r) => r.id)
    .map((r) => ({ id: r.id!, nameEn: r.name ?? "", nameAr: r.name_localized ?? "", reference: r.reference ?? "" }));
}

const int = (v: string | undefined, fallback: number) => {
  const n = Number(v);
  return v && Number.isInteger(n) && n >= 0 ? n : fallback;
};

export function readFoodicsProductModifiers(file: Uint8Array): FoodicsProductModifier[] {
  return records(file, SHAPE.productModifiers.required, SHAPE.productModifiers.what)
    .filter((r) => r.product_sku && r.modifier_name)
    .map((r) => {
      const max = int(r.maximum_options, 0);
      return {
        productSku: r.product_sku!,
        productName: r.product_name ?? "",
        modifierName: r.modifier_name!,
        modifierNameAr: r.modifier_name_localized ?? "",
        modifierReference: r.modifier_reference ?? "",
        min: int(r.minimum_options, 0),
        max: max > 0 ? max : null,
        free: int(r.free_options, 0),
        defaults: (r.default_options ?? "").split(/[,;|]/).map((s) => s.trim()).filter(Boolean),
        unique: /^(yes|true|1)$/i.test(r.unique_options ?? ""),
      };
    });
}

export function readFoodicsPriceTags(file: Uint8Array): FoodicsPriceTag[] {
  return records(file, SHAPE.priceTags.required, SHAPE.priceTags.what)
    .filter((r) => r.id)
    .map((r) => ({ id: r.id!, nameEn: r.name ?? "", nameAr: r.name_localized ?? "", orderTag: r.order_tag_name ?? "" }));
}

const TAG_SKU: Record<"priceTagProducts" | "priceTagOptions", string> = { priceTagProducts: "product_sku", priceTagOptions: "modifier_option_sku" };

export function readFoodicsTagPrices(file: Uint8Array, kind: "priceTagProducts" | "priceTagOptions"): FoodicsTagPrice[] {
  return records(file, SHAPE[kind].required, SHAPE[kind].what)
    .filter((r) => r.price_tag_id && r[TAG_SKU[kind]])
    .map((r) => {
      const n = Number(r.price);
      return { tagId: r.price_tag_id!, tagName: r.price_tag_name ?? "", tagNameAr: r.price_tag_name_localized ?? "", sku: r[TAG_SKU[kind]]!, price: r.price && Number.isFinite(n) && n >= 0 ? n : null };
    });
}

/**
 * Writes price tag prices into a price tag products or modifier options export. Changes name a price
 * tag (listId) and an item code; skuOf gives each code's SKU. Anything not in the file is skipped.
 */
export function writeFoodicsTagPrices(original: Uint8Array, kind: "priceTagProducts" | "priceTagOptions", changes: { listId: string; itemCode: string; price: number }[], skuOf: Map<string, string>) {
  const { text, header, rows } = table(original, SHAPE[kind].required, SHAPE[kind].what);
  const tagCol = header.indexOf("price_tag_id");
  const skuCol = header.indexOf(TAG_SKU[kind]);
  const priceCol = header.indexOf("price");
  const rowOf = new Map(rows.map((r) => [`${r[tagCol]?.value.trim()}|${skuKey(r[skuCol]?.value ?? "")}`, r]));
  const edits: { start: number; end: number; text: string }[] = [];
  const written: typeof changes = [];
  const skipped: (typeof changes[number] & { reason: string })[] = [];
  for (const c of changes) {
    const sku = skuOf.get(c.itemCode);
    const cell = sku ? rowOf.get(`${c.listId}|${skuKey(sku)}`)?.[priceCol] : undefined;
    if (!cell) skipped.push({ ...c, reason: "Not priced by this tag in the file" });
    else {
      edits.push({ start: cell.start, end: cell.end, text: Number.isInteger(c.price) ? String(c.price) : String(Math.round(c.price * 100) / 100) });
      written.push(c);
    }
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return { file: new TextEncoder().encode(out), written, skipped };
}

/** The files of one Foodics import, as uploaded. */
export type FoodicsBundle = Partial<Record<FoodicsFileKind, { name: string; data: Uint8Array }>>;

const MAGIC = "foodics-bundle/1\n";
const b64 = (d: Uint8Array) => {
  let s = "";
  for (let i = 0; i < d.length; i += 0x8000) s += String.fromCharCode(...d.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** One stored blob holding every file of the import, each kept byte for byte. */
export function packFoodics(bundle: FoodicsBundle): Uint8Array {
  const files = Object.fromEntries(Object.entries(bundle).map(([k, f]) => [k, { name: f!.name, data: b64(f!.data) }]));
  return new TextEncoder().encode(MAGIC + JSON.stringify(files));
}

/** A stored blob back into its files. A bare products CSV (stored before bundles) is its own bundle. */
export function unpackFoodics(stored: Uint8Array): FoodicsBundle {
  const head = new TextDecoder().decode(stored.subarray(0, MAGIC.length));
  if (head !== MAGIC) return { products: { name: "products.csv", data: stored } };
  const files = JSON.parse(new TextDecoder().decode(stored.subarray(MAGIC.length))) as Record<string, { name: string; data: string }>;
  return Object.fromEntries(Object.entries(files).map(([k, f]) => [k, { name: f.name, data: unb64(f.data) }])) as FoodicsBundle;
}

/**
 * Puts uploaded files into a bundle: by the slot each was uploaded in, or by its columns when it came
 * without one. Refuses files that aren't the export they claim to be, two files of the same kind, and
 * a bundle without the products file (it holds the prices).
 */
export function bundleFoodics(files: { kind?: FoodicsFileKind; name: string; data: Uint8Array }[]): FoodicsBundle {
  const bundle: FoodicsBundle = {};
  const problems: FoodicsFileProblem[] = [];
  for (const { kind: given, ...f } of files) {
    const looksLike = foodicsFileKind(f.data);
    const kind = given ?? looksLike;
    if (!kind) {
      problems.push({ fileName: f.name, looksLike: null, message: `"${f.name}" isn't a Foodics products, categories, modifiers, modifier options, product modifiers or price tag export.` });
      continue;
    }
    const where = given ? ` (in ${FOODICS_FILE_LABELS[given]})` : "";
    const cols = header(f.data);
    const missing = SHAPE[kind].required.filter((c) => !cols.includes(c));
    if (missing.length) {
      const hint = looksLike && looksLike !== kind ? ` It looks like the ${FOODICS_FILE_LABELS[looksLike]} export: put it under ${FOODICS_FILE_LABELS[looksLike]}.` : "";
      problems.push({ ...(given ? { slot: given } : {}), fileName: f.name, missing, looksLike, message: `"${f.name}"${where} isn't ${SHAPE[kind].what}: it has no ${missing.join(", ")} column.${hint}` });
      continue;
    }
    try {
      checkFoodicsFile(kind, f.data);
    } catch (e) {
      problems.push({ ...(given ? { slot: given } : {}), fileName: f.name, message: `"${f.name}"${where}: ${e instanceof Error ? e.message : String(e)}` });
      continue;
    }
    if (bundle[kind]) {
      problems.push({ ...(given ? { slot: given } : {}), fileName: f.name, sameAs: bundle[kind]!.name, message: `"${bundle[kind]!.name}" and "${f.name}" are the same kind of Foodics export. Upload one of them.` });
      continue;
    }
    bundle[kind] = f;
  }
  if (problems.length) throw new FoodicsFilesError(problems);
  if (!bundle.products) throw new Error("Add the Foodics products export: it holds the prices.");
  return bundle;
}
