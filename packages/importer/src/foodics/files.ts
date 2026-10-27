import { looksLikeFoodics, records } from "./foodics";

/**
 * Foodics exports a menu as several CSV files: products (with prices), categories, modifiers (choice
 * groups), modifier options (the choices, with prices) and product modifiers (which groups each
 * product offers, and how many to pick). An import takes them together as one bundle; only the
 * products file is required. Combos have no export: they are dishes with choice groups here.
 */
export type FoodicsFileKind = "products" | "categories" | "modifiers" | "modifierOptions" | "productModifiers";
export const FOODICS_FILE_KINDS: FoodicsFileKind[] = ["products", "categories", "modifiers", "modifierOptions", "productModifiers"];

/** The files whose prices an export writes back. */
export const FOODICS_PRICE_FILES = ["products", "modifierOptions"] as const satisfies FoodicsFileKind[];
export type FoodicsPriceFile = (typeof FOODICS_PRICE_FILES)[number];

/** Columns each export must have, and what to call it in an error. */
const SHAPE: Record<FoodicsFileKind, { required: string[]; what: string }> = {
  products: { required: ["id", "name", "price"], what: "a Foodics products export" },
  categories: { required: ["id", "name", "reference"], what: "a Foodics categories export" },
  modifiers: { required: ["id", "name"], what: "a Foodics modifiers export" },
  modifierOptions: { required: ["id", "modifier_name", "name", "price"], what: "a Foodics modifier options export" },
  productModifiers: { required: ["product_sku", "modifier_name"], what: "a Foodics product modifiers export" },
};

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
  if (cols.includes("price")) return null;
  // Categories and modifiers share id, name, name_localized and reference; only categories have an image.
  if (has("id", "name", "reference", "image")) return "categories";
  if (has("id", "name", "reference")) return "modifiers";
  return null;
}

/** Checks a file has the columns of the export it was given as; throws a readable error when not. */
export function checkFoodicsFile(kind: FoodicsFileKind, file: Uint8Array) {
  records(file, SHAPE[kind].required, SHAPE[kind].what);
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
  for (const { kind: given, ...f } of files) {
    const kind = given ?? foodicsFileKind(f.data);
    if (!kind) throw new Error(`"${f.name}" isn't a Foodics products, categories, modifiers, modifier options or product modifiers export.`);
    checkFoodicsFile(kind, f.data);
    if (bundle[kind]) throw new Error(`"${bundle[kind]!.name}" and "${f.name}" are the same kind of Foodics export. Upload one of them.`);
    bundle[kind] = f;
  }
  if (!bundle.products) throw new Error("Add the Foodics products export: it holds the prices.");
  return bundle;
}
