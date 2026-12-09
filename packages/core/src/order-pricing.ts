import { groupLimits } from "./options";
import type { PriceNow } from "./promotions";
import type { Localized, Minor, SnapshotProduct } from "./types";

/** One priced order line: the unit price (options included) and the chosen options at their prices now. */
export interface PricedLine {
  unitPrice: Minor;
  options: { id: string; name: Localized; price: Minor }[];
}

/**
 * Prices one unit of a dish with the options picked, the way the guest's Order sheet does: a size
 * carries the full price, choices and extras add to it, and offers on now (PriceNow) win. Refuses
 * with plain-language problems when the dish or a pick is sold out, a pick isn't the dish's, or a
 * group's limits aren't met. An empty problems list means the line can be sold as it is.
 */
export function priceLine(product: SnapshotProduct, picks: readonly string[], now: PriceNow): { line: PricedLine | null; problems: string[] } {
  const name = product.name.en || product.name.ar;
  const problems: string[] = [];
  if (product.availability === "sold_out") problems.push(`${name} is sold out`);
  const chosen = new Set(picks);
  const known = new Set(product.optionGroups.flatMap((g) => g.options.map((o) => o.id)));
  for (const id of chosen) if (!known.has(id)) problems.push(`${name}: one of the options isn't on this dish`);

  const priceOf = (o: { id: string; price: Minor }) => now.optionPrices[o.id] ?? o.price;
  const options: PricedLine["options"] = [];
  let sizePrice: Minor | null = null;
  let extras = 0;
  for (const g of product.optionGroups) {
    const picked = g.options.filter((o) => chosen.has(o.id));
    const label = g.name.en || g.name.ar || (g.kind === "size" ? "Size" : "Choices");
    const { min, max } = groupLimits(g);
    if (g.options.length && picked.length < min) problems.push(`${name}: choose ${min === 1 ? "one" : min} from ${label}`);
    if (max !== null && picked.length > max) problems.push(`${name}: choose at most ${max} from ${label}`);
    for (const o of picked) {
      if (o.availability === "sold_out") problems.push(`${name}: ${o.name.en || o.name.ar} is sold out`);
      const price = priceOf(o);
      options.push({ id: o.id, name: o.name, price });
      if (g.kind === "size") sizePrice = price;
      else extras += price;
    }
  }
  if (problems.length) return { line: null, problems };
  // A dish without a price of its own (a box) is priced by its picks, as on the guest's Order.
  return { line: { unitPrice: (sizePrice ?? now.base ?? 0) + extras, options }, problems };
}
