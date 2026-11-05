import { BADGE_LABELS, DIETARY_LABELS, cheapestPrice, missingTextsOf, type Badge, type Dietary } from "@menu/core";
import type { EditorCatalog, EditorProduct, Product } from "./api";
import { lang } from "./i18n";

/**
 * What the Master Catalog screen knows about each item without asking the server again: where it
 * sits, what is missing, and the filters and saved views built on that. Kept apart from the page
 * so the rules (what counts as "missing Arabic", how search matches Arabic) live in one place.
 */

export type Issue = "missing_ar" | "missing_en" | "missing_desc" | "missing_photo" | "missing_price" | "unplaced";
/** An issue filter: one issue, or "attention" for any serious one. */
export type IssueFilter = Issue | "attention";

export const ISSUE_LABELS: Record<Issue, string> = {
  missing_ar: "Missing Arabic",
  missing_en: "Missing English",
  missing_desc: "No description",
  missing_photo: "No photo",
  missing_price: "No price",
  unplaced: "Not in any section",
};
export const ISSUE_FILTER_LABELS: Record<IssueFilter, string> = { attention: "Needs attention", ...ISSUE_LABELS };

/** Filters stack: every chosen kind must match; inside one kind, any chosen value matches. */
export interface Filters {
  sections: string[];
  status: Status[];
  tags: string[];
  issues: IssueFilter[];
  modifiers: "" | "with" | "without";
}

/** Lifecycle: active items are on the master catalog (scheduled ones only at set hours); archived ones are not. */
export type Status = "active" | "scheduled" | "archived";
export const STATUS_LABELS: Record<Status, string> = { active: "Active", scheduled: "Scheduled", archived: "Archived" };

export const NO_FILTERS: Filters = { sections: [], status: [], tags: [], issues: [], modifiers: "" };

export const isFiltered = (f: Filters) => !!(f.sections.length || f.status.length || f.tags.length || f.issues.length || f.modifiers);

export interface SavedView {
  id: string;
  name: string;
  filters: Filters;
  query?: string;
}

/** Ready-made views; people can save their own beside these. */
export const BUILT_IN_VIEWS: SavedView[] = [
  { id: "attention", name: "Needs attention", filters: { ...NO_FILTERS, issues: ["attention"] } },
  { id: "missing_ar", name: "Missing Arabic", filters: { ...NO_FILTERS, issues: ["missing_ar"] } },
  { id: "missing_photo", name: "Missing photos", filters: { ...NO_FILTERS, issues: ["missing_photo"] } },
  { id: "modifiers", name: "Items with modifiers", filters: { ...NO_FILTERS, modifiers: "with" } },
  { id: "scheduled", name: "Scheduled items", filters: { ...NO_FILTERS, status: ["scheduled"] } },
];

export const sizeGroup = (p: Product) => p.optionGroups.find((g) => g.kind === "size" && g.options.length);

/**
 * The item's guest card price: its master price or cheapest size, plus the cheapest required
 * choices (a box priced by its choices). Null when it has none of them.
 */
export function basePrice(p: Product): { amount: number | null; from: boolean } {
  const { price, from } = cheapestPrice(p.price, p.optionGroups);
  return { amount: price, from };
}

export function tagKeys(p: Product): string[] {
  return [...(p.badges ?? []), ...(p.dietary ?? [])];
}

/** A tag's name on screen, in the dashboard's language. */
export function tagLabel(key: string): string {
  const l = lang() === "ar" ? "ar" : "en";
  return BADGE_LABELS[key as Badge]?.[l] ?? DIETARY_LABELS[key as Dietary]?.[l] ?? key;
}

/** A tag's English name, which search matches on whatever the dashboard's language. */
const tagLabelEn = (key: string) => BADGE_LABELS[key as Badge]?.en ?? DIETARY_LABELS[key as Dietary]?.en ?? key;

export function issuesOf(p: EditorProduct, placed: boolean): Issue[] {
  const out: Issue[] = [];
  // Sizes, choices and extras count too: a guest reading Arabic sees their English names otherwise.
  const texts = missingTextsOf(p);
  if (!p.name.ar.trim() || texts.some((m) => m.missing === "ar")) out.push("missing_ar");
  if (!p.name.en.trim() || texts.some((m) => m.missing === "en")) out.push("missing_en");
  if (!p.description.en.trim() && !p.description.ar.trim()) out.push("missing_desc");
  if (!p.photo && !p.imageUrl) out.push("missing_photo");
  if (basePrice(p).amount == null) out.push("missing_price");
  if (!placed) out.push("unplaced");
  return out;
}

/** Issues that make an item wrong for guests, as opposed to merely thin. */
export const SERIOUS: Issue[] = ["missing_ar", "missing_en", "missing_price", "unplaced"];

export const needsAttention = (issues: Issue[]) => issues.some((i) => SERIOUS.includes(i));

export function statusOf(p: EditorProduct): Status {
  if (p.archivedAt) return "archived";
  return p.schedule ? "scheduled" : "active";
}

/**
 * Arabic text typed many ways should match: drop diacritics and tatweel, and treat the alef, yaa
 * and taa marbuta variants alike. Latin text is lower-cased.
 */
export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي");
}

/** Everything search looks at for one item: both names and descriptions, SKU, POS reference, tags. */
export function searchText(p: EditorProduct): string {
  return normalize([p.name.en, p.name.ar, p.description.en, p.description.ar, p.sku ?? "", p.posRef ?? "", ...tagKeys(p).map(tagLabelEn)].join(" "));
}

/** Fields search looks at besides the names, in the order a match is reported. Labels are English keys for t(). */
export type MatchField = "description" | "sku" | "posRef" | "tag";
export const MATCH_LABELS: Record<MatchField, string> = { description: "Matches the description", sku: "Matches the SKU {value}", posRef: "Matches POS code {value}", tag: "Matches a tag" };

/**
 * Where a search found an item when it wasn't in either name (the names are on screen already), so a
 * result never appears without a reason. Null when there's no search or a name matched.
 */
export function matchedField(p: { name: { en: string; ar: string }; description: { en: string; ar: string }; sku?: string | null; posRef?: string | null; badges?: unknown; dietary?: unknown }, query: string): { field: MatchField; value?: string } | null {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const has = (text: string) => words.some((w) => normalize(text).includes(w));
  if (has(`${p.name.en} ${p.name.ar}`)) return null;
  if (has(`${p.description.en} ${p.description.ar}`)) return { field: "description" };
  if (p.sku && has(p.sku)) return { field: "sku", value: p.sku };
  if (p.posRef && has(p.posRef)) return { field: "posRef", value: p.posRef };
  return { field: "tag" };
}

export interface Row {
  product: EditorProduct;
  sectionIds: string[];
  issues: Issue[];
  status: Status;
  search: string;
}

/** One row per item, live and archived, with where it sits and what is missing. */
export function buildRows(data: EditorCatalog): Map<string, Row> {
  const liveSections = data.categories.filter((c) => !c.archivedAt);
  const where = new Map<string, string[]>();
  for (const c of liveSections) for (const id of c.productIds) where.set(id, [...(where.get(id) ?? []), c.id]);
  const rows = new Map<string, Row>();
  for (const p of data.products) {
    const sectionIds = where.get(p.id) ?? [];
    const issues = issuesOf(p, sectionIds.length > 0);
    rows.set(p.id, { product: p, sectionIds, issues, status: statusOf(p), search: searchText(p) });
  }
  return rows;
}

export function matches(row: Row, f: Filters, query: string): boolean {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (words.some((w) => !row.search.includes(w))) return false;
  // "Active" means on the catalog, scheduled or not; archived items only show when asked for.
  const archived = row.status === "archived";
  if (f.status.length) {
    const ok = f.status.some((s) => (s === "archived" ? archived : s === "active" ? !archived : row.status === s));
    if (!ok) return false;
  } else if (archived) return false;
  if (f.sections.length && !row.sectionIds.some((id) => f.sections.includes(id))) return false;
  if (f.tags.length && !tagKeys(row.product).some((t) => f.tags.includes(t))) return false;
  if (f.issues.length && !f.issues.every((i) => (i === "attention" ? needsAttention(row.issues) : row.issues.includes(i)))) return false;
  const hasMods = row.product.optionGroups.some((g) => g.options.length);
  if (f.modifiers === "with" && !hasMods) return false;
  if (f.modifiers === "without" && hasMods) return false;
  return true;
}
