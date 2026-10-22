import type { CatalogCategory, CatalogProduct, Locale, Localized } from "./types";

/** What a piece of menu text belongs to: a dish's name or description, a section, a group of choices, or one choice. */
export type TextKind = "name" | "description" | "section" | "group" | "option";

/** One piece of text written in one language but not the other. Guests reading the other language see `have` instead. */
export interface MissingText {
  kind: TextKind;
  /** The dish, section, group or option the text sits on. */
  id: string;
  /** The dish the text belongs to; missing for sections. */
  productId?: string;
  missing: Locale;
  /** The text in the language that has it. */
  have: string;
}

/** The language a text lacks: only when the other one is written (text missing in both is a different problem). */
export function missingLocale(t: Localized): Locale | null {
  const en = !!t.en.trim();
  const ar = !!t.ar.trim();
  if (en === ar) return null;
  return en ? "ar" : "en";
}

function add(out: MissingText[], kind: TextKind, id: string, text: Localized, productId?: string) {
  const missing = missingLocale(text);
  if (missing) out.push({ kind, id, ...(productId ? { productId } : {}), missing, have: (missing === "ar" ? text.en : text.ar).trim() });
}

/** Every text on one dish, its sizes, choices and extras included, that has only one language. */
export function missingTextsOf(p: Pick<CatalogProduct, "id" | "name" | "description" | "optionGroups">): MissingText[] {
  const out: MissingText[] = [];
  add(out, "name", p.id, p.name, p.id);
  add(out, "description", p.id, p.description, p.id);
  for (const g of p.optionGroups) {
    add(out, "group", g.id, g.name, p.id);
    for (const o of g.options) add(out, "option", o.id, o.name, p.id);
  }
  return out;
}

/** Every text in a catalog that has only one language: sections first, then each dish in order. */
export function missingTexts(products: Pick<CatalogProduct, "id" | "name" | "description" | "optionGroups">[], categories: Pick<CatalogCategory, "id" | "name">[]): MissingText[] {
  const out: MissingText[] = [];
  for (const c of categories) add(out, "section", c.id, c.name);
  for (const p of products) out.push(...missingTextsOf(p));
  return out;
}
