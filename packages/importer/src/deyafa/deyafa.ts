import { encodeRk, readBiffWorkbook, slotKey, type BiffSheet, type CellValue } from "./biff";
import { fileOffset } from "./cfb";

/**
 * Deyafa POS menu export: an .xls with four sheets.
 * - category: cat_code, cat_desc
 * - menuitem: one row per POS item (menu_item_id, Arabic names, base prices and ~50 POS-only columns)
 * - OrderChannelsPrice: price lists (dine-in, Talabat, Breadfast... per branch)
 * - OrderChannelsPriceDetail: the selling price of each item in each price list (NewPrice)
 * Every column is kept as read, so nothing the POS needs is lost; prices are written back in place.
 */

export interface DeyafaCategory {
  code: string;
  name: string;
}

export interface DeyafaItem {
  code: string;
  categoryCode: string;
  /** menu_item_desc_a, falling back to menu_item_desc. */
  name: string;
  basePrice: number | null;
  /** item_invisible */
  hidden: boolean;
  /** "Dont Make" filler rows that reserve a code. */
  placeholder: boolean;
  /** Choice category linked to the item (cat_linked), e.g. a bread or side choice. */
  linkedCategory: string | null;
  /** Every column of the row, by header name. */
  fields: Record<string, CellValue>;
}

export interface DeyafaPriceList {
  id: string;
  name: string;
}

export interface DeyafaPrice {
  listId: string;
  itemCode: string;
  price: number | null;
}

export interface DeyafaMenu {
  categories: DeyafaCategory[];
  items: DeyafaItem[];
  priceLists: DeyafaPriceList[];
  prices: DeyafaPrice[];
}

export const DEYAFA_SHEETS = { categories: "category", items: "menuitem", lists: "OrderChannelsPrice", prices: "OrderChannelsPriceDetail" } as const;

const code = (v: CellValue | undefined) => (typeof v === "number" ? String(Math.round(v)) : String(v ?? "").trim());
const text = (v: CellValue | undefined) => String(v ?? "").trim();
const num = (v: CellValue | undefined) => (typeof v === "number" ? v : v === null || v === undefined || String(v).trim() === "" ? null : Number(v));
const truthy = (v: CellValue | undefined) => v === true || (typeof v === "number" && v !== 0);

function sheet(wb: { sheets: BiffSheet[] }, name: string): BiffSheet {
  const s = wb.sheets.find((x) => x.name.trim().toLowerCase() === name.toLowerCase());
  if (!s) throw new Error(`This is not a Deyafa menu export: the "${name}" sheet is missing.`);
  return s;
}

/** Column index by header name (first row); header cells may be blank in Deyafa's detail sheet. */
function columns(s: BiffSheet, need: string[]): Record<string, number> {
  const head = s.rows[0] ?? [];
  const col: Record<string, number> = {};
  head.forEach((h, i) => {
    const k = text(h).toLowerCase();
    if (k && col[k] === undefined) col[k] = i;
  });
  for (const k of need) if (col[k.toLowerCase()] === undefined) throw new Error(`This is not a Deyafa menu export: the "${s.name}" sheet has no "${k}" column.`);
  return col;
}

function parse(file: Uint8Array) {
  const wb = readBiffWorkbook(file);
  const cats = sheet(wb, DEYAFA_SHEETS.categories);
  const items = sheet(wb, DEYAFA_SHEETS.items);
  const lists = sheet(wb, DEYAFA_SHEETS.lists);
  const prices = sheet(wb, DEYAFA_SHEETS.prices);
  const cc = columns(cats, ["cat_code", "cat_desc"]);
  const ic = columns(items, ["cat_code", "menu_item_id", "menu_item_desc", "menu_price"]);
  const lc = columns(lists, ["ID", "PriceListName"]);
  const pc = columns(prices, ["OrderChannelsPriceID", "menucode", "NewPrice"]);
  const header = (items.rows[0] ?? []).map(text);

  const menu: DeyafaMenu = { categories: [], items: [], priceLists: [], prices: [] };
  for (const r of cats.rows.slice(1)) if (r && code(r[cc.cat_code!])) menu.categories.push({ code: code(r[cc.cat_code!]), name: text(r[cc.cat_desc!]) });
  for (const r of items.rows.slice(1)) {
    if (!r || !code(r[ic.menu_item_id!])) continue;
    const fields: Record<string, CellValue> = {};
    header.forEach((h, i) => h && (fields[h] = r[i] ?? null));
    const name = text(r[ic.menu_item_desc_a ?? -1]) || text(r[ic.menu_item_desc!]);
    menu.items.push({
      code: code(r[ic.menu_item_id!]),
      categoryCode: code(r[ic.cat_code!]),
      name,
      basePrice: num(r[ic.menu_price!]),
      hidden: truthy(r[ic.item_invisible ?? -1]),
      placeholder: /^dont make$/i.test(name),
      linkedCategory: code(r[ic.cat_linked ?? -1]) || null,
      fields,
    });
  }
  for (const r of lists.rows.slice(1)) if (r && code(r[lc.id!])) menu.priceLists.push({ id: code(r[lc.id!]), name: text(r[lc.pricelistname!]) });
  const priceRows = new Map<string, number>();
  prices.rows.forEach((r, n) => {
    if (n === 0 || !r || !code(r[pc.orderchannelspriceid!])) return;
    const p = { listId: code(r[pc.orderchannelspriceid!]), itemCode: code(r[pc.menucode!]), price: num(r[pc.newprice!]) };
    priceRows.set(`${p.listId}/${p.itemCode}`, n);
    menu.prices.push(p);
  });
  const itemRows = new Map<string, number>();
  items.rows.forEach((r, n) => n > 0 && r && itemRows.set(code(r[ic.menu_item_id!]), n));
  return { wb, menu, at: { items, prices, itemRows, priceRows, itemPriceCol: ic.menu_price!, newPriceCol: pc.newprice! } };
}

export function readDeyafaMenu(file: Uint8Array): DeyafaMenu {
  return parse(file).menu;
}

export interface DeyafaPriceChange {
  /** A price list id, or "base" for the item's own menu_price. */
  listId: string;
  itemCode: string;
  price: number;
}

export interface DeyafaWriteResult {
  file: Uint8Array;
  written: DeyafaPriceChange[];
  /** Changes that could not be written: the item is not in that price list, or its cell holds no number. */
  skipped: (DeyafaPriceChange & { reason: "not_in_list" | "no_price_cell" | "does_not_fit" })[];
}

/**
 * Write new prices into a copy of the original Deyafa export. Only the price bytes change;
 * every other byte (names, POS settings, formulas, formatting) stays exactly as Deyafa wrote it.
 */
export function writeDeyafaPrices(original: Uint8Array, changes: DeyafaPriceChange[]): DeyafaWriteResult {
  const { wb, at } = parse(original);
  const out = original.slice();
  const dv = new DataView(new ArrayBuffer(8));
  const put = (streamAt: number, bytes: Uint8Array) => bytes.forEach((b, k) => (out[fileOffset(wb.stream, streamAt + k)] = b));
  const result: DeyafaWriteResult = { file: out, written: [], skipped: [] };

  for (const ch of changes) {
    const base = ch.listId === "base";
    const row = base ? at.itemRows.get(ch.itemCode) : at.priceRows.get(`${ch.listId}/${ch.itemCode}`);
    if (row === undefined) {
      result.skipped.push({ ...ch, reason: "not_in_list" });
      continue;
    }
    const slot = (base ? at.items : at.prices).slots.get(slotKey(row, base ? at.itemPriceCol : at.newPriceCol));
    if (!slot) {
      result.skipped.push({ ...ch, reason: "no_price_cell" });
      continue;
    }
    if (slot.kind === "number") {
      dv.setFloat64(0, ch.price, true);
      put(slot.at, new Uint8Array(dv.buffer.slice(0, 8)));
    } else {
      const rk = encodeRk(ch.price);
      if (rk === null) {
        result.skipped.push({ ...ch, reason: "does_not_fit" });
        continue;
      }
      dv.setUint32(0, rk, true);
      put(slot.at, new Uint8Array(dv.buffer.slice(0, 4)));
    }
    result.written.push(ch);
  }
  return result;
}
