import type { Localized, Minor, OptionGroupKind } from "@menu/core";

/** One spreadsheet row, already split into fields. Strings are raw (untrimmed). */
export interface SourceRow {
  rowNumber: number;
  categoryEn: string;
  categoryAr: string;
  nameEn: string;
  nameAr: string;
  descriptionEn: string;
  descriptionAr: string;
  price: number | null;
  /** kind is set when the source says it (AI extraction); otherwise it is guessed from the name. */
  additions: { en: string; ar: string; price: number | null; kind?: OptionGroupKind }[];
}

export interface PreviewOption {
  name: Localized;
  price: Minor;
}

export interface PreviewOptionGroup {
  kind: OptionGroupKind;
  name: Localized;
  options: PreviewOption[];
}

export interface PreviewProduct {
  /** Stable across re-imports of the same sheet: the English name plus a variant number when names collide. */
  importKey: string;
  name: Localized;
  description: Localized;
  price: Minor | null;
  optionGroups: PreviewOptionGroup[];
  /** Where the product appears: one entry per category, with the sheet row that placed it there. */
  placements: { categoryKey: string; row: number }[];
  sourceRows: number[];
}

export interface PreviewCategory {
  key: string;
  name: Localized;
}

export type IssueSeverity = "error" | "warning" | "info";

export interface ImportIssue {
  severity: IssueSeverity;
  code:
    | "missing_price"
    | "missing_name"
    | "missing_translation"
    | "missing_description"
    | "language_swapped"
    | "same_name_different_details"
    | "repeated_placement"
    | "whitespace_cleaned"
    | "low_confidence"
    | "uncertain_field"
    | "ai_extracted";
  message: string;
  rows: number[];
  importKey?: string;
}

export interface ImportPreview {
  categories: PreviewCategory[];
  products: PreviewProduct[];
  issues: ImportIssue[];
  stats: { rows: number; products: number; categories: number; placements: number; options: number };
  /** Set for PDF and photo imports: rows were proposed by AI and need a careful review. */
  source?: { kind: "ai"; model: string; currency: string | null; pages: Record<number, number> };
}

const GROUP_NAMES: Record<OptionGroupKind, Localized> = {
  size: { en: "Size", ar: "الحجم" },
  choice: { en: "Choose", ar: "اختر" },
  extra: { en: "Extras", ar: "إضافات" },
};

const SIZE_PATTERN = /^(\d+(\/\d+)?\s*(kg|kilo)|\d+\s*pieces?|small|medium|large|grand|regular)$/i;
const EXTRA_PATTERN = /^extra\b/i;
const ARABIC = /[؀-ۿ]/;
const LATIN = /[A-Za-z]/;

function clean(s: string, counter: { n: number }): string {
  const out = s.replace(/\s+/g, " ").trim();
  if (out !== s) counter.n++;
  return out;
}

function toMinor(price: number | null): Minor | null {
  return price === null || Number.isNaN(price) ? null : Math.round(price * 100);
}

function classify(nameEn: string): OptionGroupKind {
  if (SIZE_PATTERN.test(nameEn)) return "size";
  if (EXTRA_PATTERN.test(nameEn)) return "extra";
  return "choice";
}

function contentSignature(p: Omit<PreviewProduct, "importKey" | "placements" | "sourceRows">): string {
  return JSON.stringify([p.name, p.description, p.price, p.optionGroups]);
}

/**
 * Turn spreadsheet rows into a reviewable import: products deduplicated into one master
 * product with several placements, option groups inferred, and every data problem listed.
 * Nothing is written anywhere; the caller stores the preview until a person accepts it.
 */
export function buildPreview(rows: SourceRow[]): ImportPreview {
  const issues: ImportIssue[] = [];
  const ws = { n: 0 };
  const categories = new Map<string, PreviewCategory>();
  /** name key -> variants (distinct content) */
  const byName = new Map<string, { sig: string; product: PreviewProduct }[]>();
  const swappedRows: number[] = [];

  for (const r of rows) {
    const name = { en: clean(r.nameEn, ws), ar: clean(r.nameAr, ws) };
    if (!name.en && !name.ar) {
      issues.push({ severity: "error", code: "missing_name", message: "Row has no dish name and was skipped.", rows: [r.rowNumber] });
      continue;
    }
    const catName = { en: clean(r.categoryEn, ws), ar: clean(r.categoryAr, ws) };
    const catKey = (catName.en || catName.ar).toLowerCase();
    if (!categories.has(catKey)) categories.set(catKey, { key: catKey, name: catName });

    const groups: PreviewOptionGroup[] = [];
    let rowSwapped = false;
    for (const a of r.additions) {
      let en = clean(a.en, ws);
      let ar = clean(a.ar, ws);
      if (!en && !ar) continue;
      if (ARABIC.test(en) && !ARABIC.test(ar) && LATIN.test(ar)) {
        [en, ar] = [ar, en];
        rowSwapped = true;
      }
      const kind = a.kind ?? classify(en);
      const last = groups[groups.length - 1];
      const group = last && last.kind === kind ? last : { kind, name: GROUP_NAMES[kind], options: [] };
      if (group !== last) groups.push(group);
      group.options.push({ name: { en, ar }, price: toMinor(a.price) ?? 0 });
    }
    if (rowSwapped) swappedRows.push(r.rowNumber);

    const draft = {
      name,
      description: { en: clean(r.descriptionEn, ws), ar: clean(r.descriptionAr, ws) },
      price: toMinor(r.price),
      optionGroups: groups,
    };
    const sig = contentSignature(draft);
    const nameKey = name.en ? name.en.toLowerCase() : `ar:${name.ar}`;
    const variants = byName.get(nameKey) ?? [];
    byName.set(nameKey, variants);
    let match = variants.find((v) => v.sig === sig);
    if (!match) {
      const suffix = variants.length === 0 ? "" : `#${variants.length + 1}`;
      match = { sig, product: { importKey: `${nameKey}${suffix}`, ...draft, placements: [], sourceRows: [] } };
      variants.push(match);
    }
    match.product.sourceRows.push(r.rowNumber);
    if (!match.product.placements.some((pl) => pl.categoryKey === catKey)) match.product.placements.push({ categoryKey: catKey, row: r.rowNumber });
  }

  const products: PreviewProduct[] = [];
  for (const variants of byName.values()) {
    for (const { product: p } of variants) {
      products.push(p);
      const hasSizePrices = p.optionGroups.some((g) => g.kind === "size" && g.options.some((o) => o.price > 0));
      if (p.price === null && !hasSizePrices) {
        issues.push({ severity: "error", code: "missing_price", message: `"${p.name.en}" has no price.`, rows: p.sourceRows, importKey: p.importKey });
      }
      if (!p.name.en || !p.name.ar) {
        issues.push({ severity: "warning", code: "missing_translation", message: `"${p.name.en || p.name.ar}" is missing its ${p.name.en ? "Arabic" : "English"} name.`, rows: p.sourceRows, importKey: p.importKey });
      }
      if (!p.description.en && !p.description.ar) {
        issues.push({ severity: "info", code: "missing_description", message: `"${p.name.en}" has no description.`, rows: p.sourceRows, importKey: p.importKey });
      }
      if (p.sourceRows.length > 1) {
        issues.push({ severity: "info", code: "repeated_placement", message: `"${p.name.en}" appears ${p.sourceRows.length} times with identical details; imported once and placed in ${p.placements.length} categor${p.placements.length === 1 ? "y" : "ies"}.`, rows: p.sourceRows, importKey: p.importKey });
      }
    }
    if (variants.length > 1) {
      const first = variants[0]!.product;
      issues.push({
        severity: "warning",
        code: "same_name_different_details",
        message: `"${first.name.en}" appears with ${variants.length} different sets of details (Arabic name, price, description or options). Imported as ${variants.length} separate products; merge them if they are the same dish.`,
        rows: variants.flatMap((v) => v.product.sourceRows),
      });
    }
  }
  if (swappedRows.length > 0) {
    issues.push({ severity: "warning", code: "language_swapped", message: `Option names had English and Arabic in the wrong columns on ${swappedRows.length} rows; they were swapped back.`, rows: swappedRows });
  }
  if (ws.n > 0) {
    issues.push({ severity: "info", code: "whitespace_cleaned", message: `Removed stray spaces or line breaks in ${ws.n} cells.`, rows: [] });
  }

  return {
    categories: [...categories.values()],
    products,
    issues,
    stats: {
      rows: rows.length,
      products: products.length,
      categories: categories.size,
      placements: products.reduce((n, p) => n + p.placements.length, 0),
      options: products.reduce((n, p) => n + p.optionGroups.reduce((m, g) => m + g.options.length, 0), 0),
    },
  };
}
