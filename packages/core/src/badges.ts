import type { Localized } from "./types";

/**
 * Dish badges and dietary attributes. Both are set by hand by the merchant on the master
 * catalog and copied as-is into the menu: nothing here infers them from names or ingredients,
 * and there are deliberately no allergen claims (and no calories).
 */

/** Badges shown on the dish card, in display order. */
export const BADGES = ["new", "bestseller", "spicy"] as const;
export type Badge = (typeof BADGES)[number];

/** Dietary attributes. Guests can filter by the ones that appear on the menu. */
export const DIETARY = ["vegetarian", "vegan"] as const;
export type Dietary = (typeof DIETARY)[number];

export const BADGE_LABELS: Record<Badge, Localized> = {
  new: { en: "New", ar: "جديد" },
  bestseller: { en: "Bestseller", ar: "الأكثر طلبًا" },
  spicy: { en: "Spicy", ar: "حار" },
};

export const DIETARY_LABELS: Record<Dietary, Localized> = {
  vegetarian: { en: "Vegetarian", ar: "نباتي" },
  vegan: { en: "Vegan", ar: "نباتي صرف" },
};

/**
 * Known values only, each once, in the canonical order. Returns null when the input isn't a list
 * of strings, so the API can tell a bad request from an empty one.
 */
export function cleanTags<T extends string>(value: unknown, allowed: readonly T[]): T[] | null {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) return null;
  return allowed.filter((a) => value.includes(a));
}

/** The dietary attributes at least one of these dishes carries, in the canonical order: the guest's filter chips. */
export function dietaryOnMenu(products: Iterable<{ dietary?: readonly string[] }>): Dietary[] {
  const seen = new Set<string>();
  for (const p of products) for (const d of p.dietary ?? []) seen.add(d);
  return DIETARY.filter((d) => seen.has(d));
}
