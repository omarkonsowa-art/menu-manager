import type { Badge, Dietary } from "./badges";
import type { BrandDesign } from "./design";
import type { DishPhoto } from "./media";
import type { Schedule } from "./schedule";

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
  /** Fewest picks a guest must make. Missing or null: the kind's default (see groupLimits). */
  min?: number | null;
  /** Most picks allowed. Missing or null: the kind's default (one for sizes and choices, no limit for extras). */
  max?: number | null;
  options: CatalogOption[];
}

export interface CatalogProduct {
  id: string;
  name: Localized;
  description: Localized;
  price: Minor | null;
  imageUrl: string | null;
  /** An uploaded photo (with its resized versions). Missing on products without one, and on data from before uploads. */
  photo?: DishPhoto;
  optionGroups: CatalogOptionGroup[];
  /** Merchant-set badges. Missing when there are none (and on sources stored before badges existed). */
  badges?: Badge[];
  /** Merchant-set dietary attributes, never inferred. Missing when there are none. */
  dietary?: Dietary[];
  /** When the dish is offered, set once for the brand and read in each branch's timezone. Missing = always. */
  schedule?: Schedule | null;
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
  /** optionId -> sold out or hidden at this branch. Missing options are available; the key is left out when empty. */
  optionAvailability?: Record<string, Exclude<Availability, "available">>;
}

export interface BrandInfo {
  id: string;
  slug: string;
  name: Localized;
  defaultLocale: Locale;
  currency: string;
  /** Original milestone 1 colors and fonts. Superseded by design once a brand saves one. */
  theme: Theme;
  notice: Localized | null;
  /** Template, branding and this branch's banners. Missing until the brand saves a design (use defaultDesign then). */
  design?: BrandDesign;
}

export interface BranchInfo {
  id: string;
  slug: string;
  name: Localized;
  /** IANA timezone schedules are read in. Missing on menus published before schedules existed (Africa/Cairo). */
  timezone?: string;
  /** Phone and WhatsApp numbers guests can reach the branch on. Missing when none are set. */
  contact?: BranchContact;
  /** Opening hours as plain text, and the guest Wi-Fi, shown near the end of the menu. Missing when none are set. */
  details?: BranchDetails;
}

export interface BranchDetails {
  hours?: Localized;
  wifi?: { name: string; password: string | null };
}

/**
 * What the brand QR's branch picker reads: each branch with a whole-branch QR code, in order. The
 * guest page shows only those with a live menu, and links each to that branch's own QR link.
 */
export interface PickerEntry {
  brandId: string;
  branches: { id: string; token: string; name: Localized }[];
}

/** A multi-brand QR's list: one branch per brand, each with its whole-branch code, in the order guests see them. */
export interface PlaceEntry {
  orgId: string;
  branches: { id: string; brandId: string; token: string; name: Localized }[];
}

export interface BranchContact {
  phone?: string;
  whatsapp?: string;
}

/**
 * A brand menu (breakfast, lunch, Ramadan…) as one branch runs it: its sections, schedule and
 * priority there. Several can be on at once; the fallback shows only when no other menu is on.
 */
export interface BranchMenu {
  id: string;
  name: Localized;
  /** Higher priority menus are listed first when several are on. */
  priority: number;
  fallback: boolean;
  schedule: Schedule | null;
  /** Section ids in display order. */
  categoryIds: string[];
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
  /** Present only when the option is sold out at the branch (hidden options are left out). */
  availability?: "sold_out";
}

export interface SnapshotOptionGroup {
  id: string;
  kind: OptionGroupKind;
  name: Localized;
  /** Present only when the brand set them; otherwise the kind's defaults apply (groupLimits). */
  min?: number;
  max?: number;
  options: SnapshotOption[];
}

export interface SnapshotProduct {
  id: string;
  name: Localized;
  description: Localized;
  /**
   * The dish's price at the branch: its own price, or the cheapest size when sizes carry full prices.
   * The card adds the cheapest required choices on top (cheapestPrice, via priceAt).
   */
  displayPrice: Minor | null;
  /** True when displayPrice is a "from" price because sizes vary. */
  priceIsFrom: boolean;
  availability: Exclude<Availability, "hidden">;
  imageUrl: string | null;
  /** The exact uploaded photo this publication shows; files are immutable, so rollback brings back the same one. */
  photo?: DishPhoto;
  optionGroups: SnapshotOptionGroup[];
  /** Badges for the card and detail view. Missing when there are none. */
  badges?: Badge[];
  /** Dietary attributes, for the tags and the guest's filter chips. Missing when there are none. */
  dietary?: Dietary[];
  /**
   * Offers worked out at publish time, highest priority first. The guest page picks, for each price,
   * the first offer that is on at that moment. Prices here are final; nothing stacks.
   */
  offers?: SnapshotOffer[];
  /** When the dish is offered (breakfast-only, a seasonal week…). Missing = whenever its section is on. */
  schedule?: Schedule;
}

export interface SnapshotOffer {
  promotionId: string;
  name: Localized;
  priority: number;
  schedule: Schedule | null;
  /** Offer price for products priced without sizes, or null when this offer doesn't change it. */
  base: Minor | null;
  /** optionId -> offer price. */
  options: Record<string, Minor>;
}

/** A promotion listed in the snapshot, so analytics can attribute what a guest saw. */
export interface SnapshotPromotion {
  id: string;
  name: Localized;
  schedule: Schedule | null;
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
   * Products the branch offers but is not showing right now (hidden; dishes outside their own hours are added at view time).
   * Never rendered as dishes: search uses it to tell "not available now" from "not on the menu".
   */
  unavailable: { id: string; name: Localized }[];
  /** The branch's scheduled menus. Missing or empty: every section is always shown. */
  menus?: BranchMenu[];
  /** Promotions with at least one offer on this branch. */
  promotions?: SnapshotPromotion[];
}
