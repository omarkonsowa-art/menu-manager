import type { Localized } from "@menu/core";
import type { BranchProduct } from "./api";
import { nm, t } from "./i18n";

/** The one name to show for something named in both languages, as {en, ar}. */
export const lname = (n: Localized | { en: string; ar?: string }) => nm({ nameEn: n.en, nameAr: n.ar });

/**
 * How one branch differs from the brand's Master Catalog. A branch inherits names, descriptions,
 * prices and modifiers; it can sell an item or not, set its own price, and mark items or options
 * sold out or hidden. Everything it sets is an override.
 */

export type OverrideKind = "price" | "option_price" | "availability" | "option_availability" | "not_sold";

export const OVERRIDE_LABELS: Record<OverrideKind, string> = {
  price: "Price",
  option_price: "Modifier price",
  availability: "Availability",
  option_availability: "Modifier availability",
  not_sold: "Not sold here",
};

export interface Override {
  kind: OverrideKind;
  product: BranchProduct;
  /** For modifier overrides. */
  optionId?: string;
  optionName?: string;
  master: string;
  branch: string;
}

export const hasPriceOverride = (p: BranchProduct) => p.priceOverride !== null || Object.keys(p.optionPriceOverrides ?? {}).length > 0;
export const isUnavailable = (p: BranchProduct) => p.active && (p.availability === "sold_out" || p.availability === "hidden");

const AVAIL = { sold_out: "Sold out", hidden: "Hidden", available: "Available" } as const;

/** Every deviation from the master catalog, one line each, in catalog order, in the language on screen. */
export function overridesOf(products: BranchProduct[], money: (n: number | null) => string): Override[] {
  const out: Override[] = [];
  for (const p of products) {
    if (!p.active) {
      out.push({ kind: "not_sold", product: p, master: t("On the menu"), branch: t("Not sold") });
      continue;
    }
    if (p.priceOverride !== null) out.push({ kind: "price", product: p, master: money(p.price), branch: money(p.priceOverride) });
    for (const g of p.optionGroups)
      for (const o of g.options) {
        const price = p.optionPriceOverrides?.[o.id];
        if (price !== undefined) out.push({ kind: "option_price", product: p, optionId: o.id, optionName: `${lname(g.name)}: ${lname(o.name)}`, master: money(o.price), branch: money(price) });
        const state = p.optionAvailability?.[o.id];
        if (state) out.push({ kind: "option_availability", product: p, optionId: o.id, optionName: `${lname(g.name)}: ${lname(o.name)}`, master: t("Available"), branch: t(AVAIL[state]) });
      }
    if (p.availability === "sold_out" || p.availability === "hidden") out.push({ kind: "availability", product: p, master: t("Available"), branch: t(AVAIL[p.availability]) });
  }
  return out;
}

/** The branch's scope line: what it inherits, what it overrides, what guests can't order. */
export function branchCounts(products: BranchProduct[]) {
  const active = products.filter((p) => p.active);
  return {
    total: products.length,
    sold: active.length,
    inherited: active.filter((p) => !hasPriceOverride(p) && !Object.keys(p.optionAvailability ?? {}).length && (p.availability ?? "available") === "available").length,
    overridden: active.filter(hasPriceOverride).length,
    unavailable: active.filter(isUnavailable).length,
    notSold: products.length - active.length,
  };
}
