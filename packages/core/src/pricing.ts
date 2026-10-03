import type {
  BranchProductState,
  CatalogProduct,
  Minor,
  SnapshotOptionGroup,
  SnapshotProduct,
} from "./types";

/** Effective base price in a branch: the branch override wins, otherwise the master price. */
export function effectiveBasePrice(product: CatalogProduct, state: BranchProductState): Minor | null {
  return state.priceOverride ?? product.price;
}

/**
 * Resolve one master product into what a branch shows guests.
 * Returns null when the product is hidden in this branch.
 */
export function resolveBranchProduct(
  product: CatalogProduct,
  state: BranchProductState,
): SnapshotProduct | null {
  if (state.availability === "hidden") return null;

  const optionGroups: SnapshotOptionGroup[] = product.optionGroups.map((g) => ({
    id: g.id,
    kind: g.kind,
    name: g.name,
    options: g.options.map((o) => ({
      id: o.id,
      name: o.name,
      price: state.optionPriceOverrides[o.id] ?? o.price,
    })),
  }));

  const base = effectiveBasePrice(product, state);
  const sizes = optionGroups.find((g) => g.kind === "size");
  let displayPrice = base;
  let priceIsFrom = false;
  if (sizes && sizes.options.length > 0) {
    const prices = sizes.options.map((o) => o.price);
    const min = Math.min(...prices);
    displayPrice = min;
    priceIsFrom = prices.some((p) => p !== min);
  }

  return {
    id: product.id,
    name: product.name,
    description: product.description,
    displayPrice,
    priceIsFrom,
    availability: state.availability,
    imageUrl: product.imageUrl,
    ...(product.photo ? { photo: product.photo } : {}),
    optionGroups,
    ...(product.badges?.length ? { badges: product.badges } : {}),
    ...(product.dietary?.length ? { dietary: product.dietary } : {}),
    ...(product.schedule ? { schedule: product.schedule } : {}),
  };
}

/** Format minor units for display, e.g. 27000 -> "270" or "270.50". Digits stay Latin in both languages. */
export function formatMoney(minor: Minor, currency: string, locale: "en" | "ar"): string {
  const major = minor / 100;
  const amount = Number.isInteger(major) ? major.toString() : major.toFixed(2);
  const label = currency === "EGP" ? (locale === "ar" ? "ج.م" : "EGP") : currency;
  return locale === "ar" ? `${amount} ${label}` : `${label} ${amount}`;
}
