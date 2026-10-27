import { groupLimits } from "./options";
import type {
  BranchProductState,
  CatalogProduct,
  Minor,
  OptionGroupKind,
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

  // Options hidden at the branch are left out; sold-out ones stay, marked, so guests see them greyed.
  const optionAvailability = state.optionAvailability ?? {};
  const optionGroups: SnapshotOptionGroup[] = product.optionGroups.map((g) => ({
    id: g.id,
    kind: g.kind,
    name: g.name,
    ...(g.kind !== "size" && g.min != null ? { min: g.min } : {}),
    ...(g.kind !== "size" && g.max != null ? { max: g.max } : {}),
    options: g.options
      .filter((o) => optionAvailability[o.id] !== "hidden")
      .map((o) => ({
        id: o.id,
        name: o.name,
        price: state.optionPriceOverrides[o.id] ?? o.price,
        ...(optionAvailability[o.id] === "sold_out" ? { availability: "sold_out" as const } : {}),
      })),
  }));

  const base = effectiveBasePrice(product, state);
  const sizes = optionGroups.find((g) => g.kind === "size");
  let displayPrice = base;
  let priceIsFrom = false;
  if (sizes && sizes.options.length > 0) {
    const prices = fromPriceOptions(sizes).map((o) => o.price);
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

/** The sizes a "from" price is taken from: the ones a guest can pick now, or all of them when every size is sold out. */
export function fromPriceOptions<T extends { availability?: "sold_out" }>(sizes: { options: T[] }): T[] {
  const open = sizes.options.filter((o) => o.availability !== "sold_out");
  return open.length ? open : sizes.options;
}

/**
 * The price on a dish's card: its own price, or the cheapest size. A dish with neither (no price,
 * or 0), like a box, is priced by its choices: the cheapest picks each required group asks for.
 * `from` is true when other sizes or picks cost more. Dishes with a price of their own keep it,
 * so a paid sauce choice doesn't turn every card into a "from" price.
 * `priceOf` gives an option's price now (offers, branch prices); sold-out options are skipped
 * unless every option in the group is sold out. Null when the dish has no price and its required
 * picks cost nothing.
 */
export function cheapestPrice<O extends { price: Minor; availability?: "sold_out" }>(
  base: Minor | null,
  groups: { kind: OptionGroupKind; min?: number | null; max?: number | null; options: O[] }[],
  priceOf: (o: O) => Minor = (o) => o.price,
): { price: Minor | null; from: boolean } {
  let price = base;
  let from = false;
  const sizes = groups.find((g) => g.kind === "size" && g.options.length);
  if (sizes) {
    const prices = fromPriceOptions(sizes).map(priceOf);
    price = Math.min(...prices);
    from = prices.some((p) => p !== price);
  }
  if (sizes || price) return { price, from };
  for (const g of groups) {
    const { min, max } = groupLimits(g);
    if (g.kind === "size" || min === 0 || !g.options.length) continue;
    const prices = fromPriceOptions(g).map(priceOf).sort((a, b) => a - b);
    const least = prices.slice(0, min).reduce((a, b) => a + b, 0);
    const varies = prices.some((p) => p !== prices[0]) || ((max === null || max > min) && prices[prices.length - 1]! > 0);
    if (price === null && least === 0 && !varies) continue;
    price = (price ?? 0) + least;
    from ||= varies;
  }
  return { price, from };
}

/** Format minor units for display, e.g. 27000 -> "270" or "270.50". Digits stay Latin in both languages. */
export function formatMoney(minor: Minor, currency: string, locale: "en" | "ar"): string {
  const major = minor / 100;
  const amount = Number.isInteger(major) ? major.toString() : major.toFixed(2);
  const label = currency === "EGP" ? (locale === "ar" ? "ج.م" : "EGP") : currency;
  return locale === "ar" ? `${amount} ${label}` : `${label} ${amount}`;
}
