import { RULES_V1 } from "./rules";

/**
 * Normalise a search query for matching and grouping: lowercase, collapse spaces, strip Arabic
 * diacritics and tatweel, unify alef forms, taa marbuta and alef maqsura, Arabic-Indic digits to 0-9.
 * Display text is never altered; this is only for comparing and reporting.
 */
export function normalizeQuery(q: string): string {
  return q
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/\s+/g, " ")
    .trim();
}

/** Query text as stored: truncated, and redacted when it looks like a phone number or email. */
export function sanitizeQuery(norm: string): string {
  if (/@/.test(norm) || (norm.match(/\d/g)?.length ?? 0) >= 7) return "[redacted]";
  return norm.slice(0, RULES_V1.searchMaxChars);
}

/** A new query starts a new search episode when its first two letters differ from the last one. */
export function isUnrelated(prev: string, next: string): boolean {
  return prev.slice(0, 2) !== next.slice(0, 2);
}
