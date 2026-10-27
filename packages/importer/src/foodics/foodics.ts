/**
 * Foodics products export: a UTF-8 CSV (with a byte order mark) with one row per product.
 * Columns used: id, name, sku, category_reference, is_active, price, description, image,
 * name_localized and description_localized (Arabic). The export carries one price per product,
 * the one every branch charges unless Foodics has a branch price for it.
 * Prices are written back by replacing only the price cell of changed rows; every other byte of
 * the file stays as Foodics wrote it.
 */

export interface FoodicsProduct {
  /** Foodics' product id (a UUID), stable across exports. */
  id: string;
  sku: string;
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  categoryRef: string;
  price: number | null;
  active: boolean;
  image: string;
  /**
   * Set when the product is another channel's price for a dish ("Mabroom Plus - Breadfast"):
   * the channel, and the dish's name without the suffix.
   */
  channel: { id: string; baseName: string; baseNameAr: string } | null;
  /** Every column of the row, by header name. */
  fields: Record<string, string>;
}

export interface FoodicsMenu {
  products: FoodicsProduct[];
}

interface Cell {
  value: string;
  /** Where the raw cell text (quotes included) sits in the decoded file, in characters. */
  start: number;
  end: number;
}

const BOM = "﻿";
const REQUIRED = ["id", "name", "price"];

/** RFC 4180 rows with the position of each cell, so a cell can be replaced without touching the rest. */
function parseCsv(text: string): Cell[][] {
  const rows: Cell[][] = [];
  let row: Cell[] = [];
  let i = text.startsWith(BOM) ? 1 : 0;
  const n = text.length;
  while (i <= n) {
    const start = i;
    let value = "";
    if (text[i] === '"') {
      i++;
      for (;;) {
        if (i >= n) throw new Error("This Foodics file has an unclosed quote.");
        if (text[i] === '"') {
          if (text[i + 1] === '"') {
            value += '"';
            i += 2;
            continue;
          }
          i++;
          break;
        }
        value += text[i++];
      }
    } else {
      while (i < n && text[i] !== "," && text[i] !== "\n" && text[i] !== "\r") value += text[i++];
    }
    row.push({ value, start, end: i });
    if (text[i] === ",") {
      i++;
      continue;
    }
    rows.push(row);
    row = [];
    if (text[i] === "\r") i++;
    if (text[i] === "\n") i++;
    if (i >= n) break;
  }
  // A trailing newline leaves no empty last row; a lone empty line in the middle is dropped too.
  return rows.filter((r) => r.length > 1 || r[0]!.value !== "");
}

// ignoreBOM keeps the byte order mark in the text, so a written file still starts with it.
const decode = (file: Uint8Array) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(file);

/** The file's header and rows; throws when it isn't UTF-8 or lacks one of the required columns. */
export function table(file: Uint8Array, required: string[] = REQUIRED, what = "a Foodics products export") {
  let text: string;
  try {
    text = decode(file);
  } catch {
    throw new Error(`This file isn't ${what}: it isn't UTF-8 text.`);
  }
  const rows = parseCsv(text);
  const header = (rows[0] ?? []).map((c) => c.value.trim());
  const missing = required.filter((h) => !header.includes(h));
  if (missing.length) throw new Error(`This file isn't ${what}: it has no ${missing.join(", ")} column.`);
  return { text, header, rows: rows.slice(1) };
}

/** Each row as { column: value }, trimmed. */
export function records(file: Uint8Array, required: string[], what: string): Record<string, string>[] {
  const { header, rows } = table(file, required, what);
  return rows.map((r) => Object.fromEntries(header.map((h, i) => [h, (r[i]?.value ?? "").trim()])));
}

const priceOf = (v: string) => {
  const s = v.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? n : null;
};

export function readFoodicsMenu(file: Uint8Array): FoodicsMenu {
  const { header, rows } = table(file);
  const products: FoodicsProduct[] = [];
  for (const r of rows) {
    const fields = Object.fromEntries(header.map((h, i) => [h, r[i]?.value ?? ""]));
    const id = fields.id!.trim();
    if (!id) continue;
    products.push({
      id,
      sku: (fields.sku ?? "").trim(),
      nameEn: (fields.name ?? "").trim(),
      nameAr: (fields.name_localized ?? "").trim(),
      descriptionEn: (fields.description ?? "").trim(),
      descriptionAr: (fields.description_localized ?? "").trim(),
      categoryRef: (fields.category_reference ?? "").trim(),
      price: priceOf(fields.price ?? ""),
      active: !/^(no|false|0)$/i.test((fields.is_active ?? "").trim()),
      image: (fields.image ?? "").trim(),
      channel: channelOf((fields.name ?? "").trim(), (fields.name_localized ?? "").trim()),
      fields,
    });
  }
  return { products };
}

/** Delivery apps a product name can end with, and the channel they are. */
const CHANNEL_SUFFIX: [RegExp, string][] = [
  [/^(.*?)\s*[-–]\s*(breadfast|بريد ?فاست)\s*$/i, "breadfast"],
  [/^(.*?)\s*[-–]\s*(talabat|طلبات)\s*$/i, "talabat"],
];

function channelOf(nameEn: string, nameAr: string): FoodicsProduct["channel"] {
  for (const [re, id] of CHANNEL_SUFFIX) {
    const en = re.exec(nameEn);
    if (!en) continue;
    return { id, baseName: en[1]!.trim(), baseNameAr: re.exec(nameAr)?.[1]?.trim() ?? nameAr };
  }
  return null;
}

/**
 * Which file row holds an item's price in a price list. The main list ("price") is the product's own
 * row; a channel list ("breadfast") is the "<dish> - Breadfast" row, found from the dish's code, or
 * the channel row's own id when the file has no plain row for that dish.
 */
export function foodicsRowFor(menu: FoodicsMenu, listId: string, itemCode: string): FoodicsProduct | undefined {
  const own = menu.products.find((p) => p.id === itemCode);
  if (listId === FOODICS_PRICE_LIST) return own && !own.channel ? own : undefined;
  if (own?.channel) return own.channel.id === listId ? own : undefined;
  if (!own) return undefined;
  return menu.products.find((p) => p.channel?.id === listId && p.channel.baseName.toLowerCase() === own.nameEn.toLowerCase());
}

/** Foodics writes whole prices without decimals (40) and others with them (12.5). */
const formatPrice = (p: number) => (Number.isInteger(p) ? String(p) : String(Math.round(p * 100) / 100));

/**
 * Writes prices into the original file. Changes name a price list and an item code, resolved to a
 * row by foodicsRowFor. Anything not in the file is skipped and reported.
 */
export function writeFoodicsPrices(original: Uint8Array, changes: { listId: string; itemCode: string; price: number }[]) {
  const { text, header, rows } = table(original);
  const menu = readFoodicsMenu(original);
  const idCol = header.indexOf("id");
  const priceCol = header.indexOf("price");
  const rowById = new Map(rows.map((r) => [r[idCol]?.value.trim() ?? "", r]));
  const edits: { start: number; end: number; text: string }[] = [];
  const written: typeof changes = [];
  const skipped: (typeof changes[number] & { reason: string })[] = [];
  for (const c of changes) {
    const product = foodicsRowFor(menu, c.listId, c.itemCode);
    const cell = product ? rowById.get(product.id)?.[priceCol] : undefined;
    if (!cell) skipped.push({ ...c, reason: "Product not in the file" });
    else {
      edits.push({ start: cell.start, end: cell.end, text: formatPrice(c.price) });
      written.push(c);
    }
  }
  let out = text;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return { file: new TextEncoder().encode(out), written, skipped };
}

/** The products export's own price: the one every branch charges. Channel rows add a list each. */
export const FOODICS_PRICE_LIST = "price";

/** True when the bytes look like a Foodics products export (CSV with Foodics' product columns). */
export function looksLikeFoodics(file: Uint8Array): boolean {
  try {
    // Not fatal: the first 4 KB may end inside a multi-byte character.
    const head = new TextDecoder().decode(file.subarray(0, 4096)).split(/\r?\n/, 1)[0]!.replace(BOM, "");
    const cols = head.split(",").map((c) => c.trim());
    // Modifier options have the same columns plus the modifier they belong to.
    return ["id", "name", "sku", "price", "name_localized"].every((c) => cols.includes(c)) && !cols.includes("modifier_name");
  } catch {
    return false;
  }
}
