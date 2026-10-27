import { isActive, schedulesOverlap, type Schedule } from "./schedule";
import { isRequired } from "./options";
import { cheapestPrice } from "./pricing";
import type { CatalogCategory, CatalogProduct, Localized, Minor, SnapshotOffer, SnapshotProduct } from "./types";

/**
 * fixed_price  the targeted price becomes `value` (minor units)
 * percent_off  `value` percent off (more than 0, at most 100)
 * amount_off   `value` minor units off
 */
export type PromotionKind = "fixed_price" | "percent_off" | "amount_off";

/** A promotion as it applies to one branch (the API has already checked it targets that branch). */
export interface PromotionInput {
  id: string;
  name: Localized;
  kind: PromotionKind;
  value: number;
  /** Higher wins when several are on at once. Equal priorities on the same price block publishing. */
  priority: number;
  schedule: Schedule | null;
  /** Whether the offer may bring a price to zero (needs promotion.zero_price to set). */
  allowZeroPrice: boolean;
  /** Whole products: their base price and every size. Extras keep their prices. */
  productIds: string[];
  /** Every product placed in these categories, counted once however many placements it has. */
  categoryIds: string[];
  /** Single options: a size, or an extra/choice. */
  optionIds: string[];
}

/** One price an offer can change: a product's base price, or one option's price. */
type PriceKey = `p:${string}` | `o:${string}`;

/** A promotion that changed nothing, or was skipped for a price, and why. Shown before publishing. */
export interface PromotionWarning {
  promotionId: string;
  productId?: string;
  text: string;
}

export function promotionProblems(p: Pick<PromotionInput, "kind" | "value" | "priority">): string[] {
  const out: string[] = [];
  if (!Number.isInteger(p.priority)) out.push("Priority must be a whole number");
  if (p.kind === "percent_off" && !(p.value > 0 && p.value <= 100)) out.push("A percentage must be more than 0 and at most 100");
  if ((p.kind === "fixed_price" || p.kind === "amount_off") && !(Number.isInteger(p.value) && p.value >= 0)) out.push("The amount must be a whole number of piastres");
  if (p.kind === "amount_off" && p.value === 0) out.push("The amount off must be more than 0");
  return out;
}

/** The discounted price, rounded once to the piastre. */
export function applyDiscount(kind: PromotionKind, value: number, base: Minor): Minor {
  if (kind === "fixed_price") return value;
  if (kind === "amount_off") return base - value;
  return Math.round((base * (100 - value)) / 100);
}

/** Which of a product's prices each promotion targets. */
function targetsOf(promo: PromotionInput, products: CatalogProduct[], categories: CatalogCategory[]) {
  const wholeProducts = new Set(promo.productIds);
  for (const c of categories) if (promo.categoryIds.includes(c.id)) for (const id of c.productIds) wholeProducts.add(id);
  const options = new Set(promo.optionIds);
  const out = new Map<string, Set<PriceKey>>();
  for (const p of products) {
    const keys = new Set<PriceKey>();
    const whole = wholeProducts.has(p.id);
    if (whole) keys.add(`p:${p.id}`);
    for (const g of p.optionGroups) {
      for (const o of g.options) {
        // A whole-product offer covers sizes (they are full prices) but not extras, which keep their stated price.
        if ((whole && g.kind === "size") || options.has(o.id)) keys.add(`o:${o.id}`);
      }
    }
    if (keys.size) out.set(p.id, keys);
  }
  return out;
}

/**
 * Work out every offer price for the branch at publish time, so the guest page only picks which
 * offer is on and never does price arithmetic. Prices an offer can't lower (a fixed price at or
 * above the branch price, or a discount that would reach zero without permission) are skipped and
 * reported as warnings.
 */
export function resolveOffers(
  resolved: Record<string, SnapshotProduct>,
  promotions: PromotionInput[],
  products: CatalogProduct[],
  categories: CatalogCategory[],
): { offers: Record<string, SnapshotOffer[]>; warnings: PromotionWarning[] } {
  const offers: Record<string, SnapshotOffer[]> = {};
  const warnings: PromotionWarning[] = [];
  for (const promo of promotions) {
    let applied = 0;
    for (const [productId, keys] of targetsOf(promo, products, categories)) {
      const product = resolved[productId];
      if (!product) continue;
      const offer: SnapshotOffer = { promotionId: promo.id, name: promo.name, priority: promo.priority, schedule: promo.schedule, base: null, options: {} };
      const tryPrice = (base: Minor | null): Minor | null => {
        if (base === null) return null;
        const price = applyDiscount(promo.kind, promo.value, base);
        if (price >= base) {
          warnings.push({ promotionId: promo.id, productId, text: `${product.name.en || product.name.ar}: the offer price isn't below the current price, so it isn't shown` });
          return null;
        }
        if (price < 0 || (price === 0 && !promo.allowZeroPrice)) {
          warnings.push({ promotionId: promo.id, productId, text: `${product.name.en || product.name.ar}: the offer would make it free, which this promotion doesn't allow` });
          return null;
        }
        return price;
      };
      // Products with sizes are priced by size, so their sizes carry the offer instead of a base price.
      const hasSizes = product.optionGroups.some((g) => g.kind === "size" && g.options.length);
      // A dish priced by its choices (a box with no price of its own) carries a whole-dish offer on
      // its required choices. Only a percentage splits fairly across them.
      const byChoices = !hasSizes && !product.displayPrice && product.optionGroups.some((g) => g.kind !== "size" && isRequired(g) && g.options.some((o) => o.price > 0));
      const covered = new Set(keys);
      if (keys.has(`p:${productId}`) && byChoices) {
        if (promo.kind === "percent_off") {
          for (const g of product.optionGroups) if (g.kind !== "size" && isRequired(g)) for (const o of g.options) if (o.price > 0) covered.add(`o:${o.id}`);
        } else {
          warnings.push({ promotionId: promo.id, productId, text: `${product.name.en || product.name.ar}: its price comes from its choices, so only a percentage offer can lower it` });
        }
      } else if (keys.has(`p:${productId}`) && !hasSizes) offer.base = tryPrice(product.displayPrice);
      for (const g of product.optionGroups) for (const o of g.options) if (covered.has(`o:${o.id}`)) {
        const price = tryPrice(o.price);
        if (price !== null) offer.options[o.id] = price;
      }
      if (offer.base === null && !Object.keys(offer.options).length) continue;
      (offers[productId] ??= []).push(offer);
      applied++;
    }
    if (!applied) warnings.push({ promotionId: promo.id, text: `${promo.name.en || promo.name.ar}: no dish on this branch's menu gets a lower price from it` });
  }
  for (const list of Object.values(offers)) list.sort((a, b) => b.priority - a.priority);
  return { offers, warnings };
}

/** Promotions with the same priority that could be on at the same time for the same price. Publishing is blocked while any exist. */
export function promotionConflicts(promotions: PromotionInput[], products: CatalogProduct[], categories: CatalogCategory[]): { promotionIds: [string, string]; text: string }[] {
  const keysByPromo = promotions.map((p) => ({ p, keys: new Set([...targetsOf(p, products, categories).values()].flatMap((s) => [...s])) }));
  const out: { promotionIds: [string, string]; text: string }[] = [];
  for (let i = 0; i < keysByPromo.length; i++) {
    for (let j = i + 1; j < keysByPromo.length; j++) {
      const a = keysByPromo[i]!;
      const b = keysByPromo[j]!;
      if (a.p.priority !== b.p.priority || !schedulesOverlap(a.p.schedule, b.p.schedule)) continue;
      if (![...a.keys].some((k) => b.keys.has(k))) continue;
      out.push({
        promotionIds: [a.p.id, b.p.id],
        text: `"${a.p.name.en || a.p.name.ar}" and "${b.p.name.en || b.p.name.ar}" have the same priority, can run at the same time and change the same prices. Give one a higher priority.`,
      });
    }
  }
  return out;
}

/** What a guest sees for one product at one moment: one winning offer per price, never stacked. */
export interface PriceNow {
  displayPrice: Minor | null;
  priceIsFrom: boolean;
  /** The undiscounted card price, shown struck through, when the card price is lowered. */
  wasPrice: Minor | null;
  /** optionId -> price now, for options an active offer lowers. */
  optionPrices: Record<string, Minor>;
  /** Promotions setting any price shown now (for the struck-through display and analytics). */
  promotionIds: string[];
  /** The dish's own price now, before sizes and choices (offers applied): what picks are added to. */
  base: Minor | null;
}

export function priceAt(product: SnapshotProduct, at: Date, tz: string): PriceNow {
  const active = (product.offers ?? []).filter((o) => isActive(o.schedule, at, tz));
  const used = new Set<string>();
  // Offers are sorted by priority, highest first, so the first one that has a price wins it.
  let base: Minor | null = product.displayPrice;
  let baseLowered = false;
  for (const o of active) if (o.base !== null && !baseLowered) {
    base = o.base;
    baseLowered = true;
    used.add(o.promotionId);
  }
  const optionPrices: Record<string, Minor> = {};
  for (const g of product.optionGroups) {
    for (const opt of g.options) {
      const win = active.find((o) => opt.id in o.options);
      if (win) {
        optionPrices[opt.id] = win.options[opt.id]!;
        used.add(win.promotionId);
      }
    }
  }
  // The card shows the cheapest full pick: sizes and required choices count, at their prices now.
  const now = cheapestPrice(base, product.optionGroups, (o) => optionPrices[o.id] ?? o.price);
  const usual = cheapestPrice(product.displayPrice, product.optionGroups);
  const displayPrice = now.price;
  const priceIsFrom = now.from;
  const wasPrice = displayPrice !== null && usual.price !== null && displayPrice < usual.price ? usual.price : null;
  return { displayPrice, priceIsFrom, wasPrice, optionPrices, promotionIds: [...used], base };
}
