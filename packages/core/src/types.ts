/** Text in both supported languages. Arabic may be missing on imported data. */
export interface Localized {
  en: string;
  ar: string;
}

export type Locale = "en" | "ar";

/** Money is always stored in minor units (piastres for EGP) to avoid float errors. */
export type Minor = number;

export type Availability = "available" | "sold_out" | "hidden";

/**
 * size:   pick exactly one; the option price is the FULL price of that size.
 * choice: pick one; the option price is added to the base price (usually 0).
 * extra:  pick any; the option price is added to the base price.
 */
export type OptionGroupKind = "size" | "choice" | "extra";

/** Master catalog data, as the pricing engine needs it. */
export interface CatalogOption {
  id: string;
  name: Localized;
  price: Minor;
}

export interface CatalogOptionGroup {
  id: string;
  kind: OptionGroupKind;
  name: Localized;
  options: CatalogOption[];
}

export interface CatalogProduct {
  id: string;
  name: Localized;
  description: Localized;
  price: Minor | null;
  imageUrl: string | null;
  optionGroups: CatalogOptionGroup[];
}

export interface CatalogCategory {
  id: string;
  name: Localized;
  /** Product ids in display order. One product may sit in several categories. */
  productIds: string[];
}

/** What a branch changes on top of the master catalog. Absent product = not active in the branch. */
export interface BranchProductState {
  productId: string;
  availability: Availability;
  priceOverride: Minor | null;
  /** optionId -> price override */
  optionPriceOverrides: Record<string, Minor>;
}

export interface BrandInfo {
  id: string;
  slug: string;
  name: Localized;
  defaultLocale: Locale;
  currency: string;
  theme: Theme;
  notice: Localized | null;
}

export interface BranchInfo {
  id: string;
  slug: string;
  name: Localized;
}

export interface Theme {
  primary: string;
  background: string;
  surface: string;
  text: string;
  fontEn: string;
  fontAr: string;
}

/* ---------- Published snapshot: the only thing the guest menu reads ---------- */

export interface SnapshotOption {
  id: string;
  name: Localized;
  price: Minor;
}

export interface SnapshotOptionGroup {
  id: string;
  kind: OptionGroupKind;
  name: Localized;
  options: SnapshotOption[];
}

export interface SnapshotProduct {
  id: string;
  name: Localized;
  description: Localized;
  /** Price shown on the card: base price, or the cheapest size when sizes carry full prices. */
  displayPrice: Minor | null;
  /** True when displayPrice is a "from" price because sizes vary. */
  priceIsFrom: boolean;
  availability: Exclude<Availability, "hidden">;
  imageUrl: string | null;
  optionGroups: SnapshotOptionGroup[];
}

export interface SnapshotCategory {
  id: string;
  name: Localized;
  productIds: string[];
}

export interface MenuSnapshot {
  schema: 1;
  publicationId: string;
  publishedAt: string;
  brand: BrandInfo;
  branch: BranchInfo;
  categories: SnapshotCategory[];
  products: Record<string, SnapshotProduct>;
  /**
   * Products the branch offers but is not showing right now (hidden; later also out of schedule).
   * Never rendered as dishes: search uses it to tell "not available now" from "not on the menu".
   */
  unavailable: { id: string; name: Localized }[];
}
