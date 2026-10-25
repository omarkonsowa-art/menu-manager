import { normalizeArabic } from "./deyafa/match";
import { readDeyafaMenu, writeDeyafaPrices, type DeyafaMenu } from "./deyafa/deyafa";
import { FOODICS_PRICE_LIST, looksLikeFoodics, readFoodicsMenu, writeFoodicsPrices, type FoodicsMenu } from "./foodics/foodics";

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
}

export interface PosMenu {
  provider: PosProvider;
  categories: { code: string; name: string }[];
  items: PosItem[];
  /** Price lists: one per branch and sales channel, as the POS names them. */
  priceLists: { id: string; name: string; allBranches?: boolean; channel?: string }[];
  /** Price of each item in each list, in major units (EGP), as the POS stores them. */
  prices: { listId: string; itemCode: string; price: number | null }[];
}

export interface PosPriceChange {
  listId: string;
  itemCode: string;
  price: number;
}

export interface PosWriteResult {
  file: Uint8Array;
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
  read(file: Uint8Array): PosMenu;
  write(original: Uint8Array, changes: PosPriceChange[]): PosWriteResult;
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
export function foodicsToPosMenu(m: FoodicsMenu): PosMenu {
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
    items.push({ code: p.id, name: nameAr || nameEn, nameEn, categoryCode: p.categoryRef, choiceCategories: [], choiceRequired: false, maxChoices: null, hidden: !p.active, placeholder: false });
  }
  return {
    provider: "foodics",
    categories: [...new Set(m.products.map((p) => p.categoryRef))].map((code) => ({ code, name: code })),
    items,
    priceLists: [
      { id: FOODICS_PRICE_LIST, name: "Foodics price", allBranches: true, channel: "dine_in" },
      ...[...channels].map((c) => ({ id: c, name: `Foodics ${c[0]!.toUpperCase()}${c.slice(1)} price`, allBranches: true, channel: c })),
    ],
    prices,
  };
}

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
    read: (file) => foodicsToPosMenu(readFoodicsMenu(file)),
    write: (original, changes) => writeFoodicsPrices(original, changes),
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
