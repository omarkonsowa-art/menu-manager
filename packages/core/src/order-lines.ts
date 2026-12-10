import { groupLimits } from "./options";
import type { PriceNow } from "./promotions";
import type { MenuSnapshot, Minor, SnapshotProduct } from "./types";

/*
 * A guest's Order, line by line: what the web menu (apps/guest) and the guest app share so both
 * pick defaults, keep saved lines valid and add up prices the same way. The API prices every
 * line again with priceLine() when the order is placed.
 */

/** One line on the guest's Order. Options are stored by id so a republished menu can't shift them. */
export interface OrderLine {
  pid: string;
  qty: number;
  /** option group id -> chosen option ids */
  sel: Record<string, string[]>;
}

export type OptionGroup = SnapshotProduct["optionGroups"][number];


/** An option or dish a guest can have now (not sold out). */
export const isOpen = (o: { availability?: "sold_out" }) => o.availability !== "sold_out";

/** Default choices for a dish: the cheapest size and the first of a pick-one choice that guests can have now, no extras. */
export function defaultSelection(p: SnapshotProduct): Record<string, string[]> {
  const sel: Record<string, string[]> = {};
  for (const g of p.optionGroups) {
    const avail = g.options.filter(isOpen);
    const { min, max } = groupLimits(g);
    if (g.kind === "size") sel[g.id] = avail.length ? [avail.reduce((a, b) => (b.price < a.price ? b : a)).id] : [];
    else if (min === 1 && max === 1 && avail.length) sel[g.id] = [avail.reduce((a, b) => (b.price < a.price ? b : a)).id];
    else sel[g.id] = [];
  }
  return sel;
}

/**
 * Fit a saved line to the current menu: drop options that no longer exist and fill in
 * required picks. Returns null when the dish is gone from the menu.
 */
export function reconcileLine(line: OrderLine, data: MenuSnapshot): OrderLine | null {
  const p = data.products[line.pid];
  if (!p || !(line.qty >= 1)) return null;
  const defaults = defaultSelection(p);
  const sel: Record<string, string[]> = {};
  for (const g of p.optionGroups) {
    const { max } = groupLimits(g);
    const kept = (line.sel?.[g.id] ?? []).filter((id) => g.options.some((o) => o.id === id)).slice(0, max ?? undefined);
    sel[g.id] = kept.length || max !== 1 ? kept : (defaults[g.id] ?? []);
  }
  return { pid: p.id, qty: Math.min(99, Math.floor(line.qty)), sel };
}

/**
 * A tap on an option: in a pick-one group it replaces the pick (tapping it again clears an optional
 * one); otherwise it toggles, and a tap past the group's maximum changes nothing. Sold-out options can't be picked.
 */
export function toggleOption(g: OptionGroup, cur: string[], id: string): string[] {
  const o = g.options.find((x) => x.id === id);
  if (!o) return cur;
  const { min, max } = groupLimits(g);
  if (cur.includes(id)) return max === 1 && min > 0 ? cur : cur.filter((x) => x !== id);
  if (!isOpen(o)) return cur;
  if (max === 1) return [id];
  if (max !== null && cur.length >= max) return cur;
  return g.options.map((x) => x.id).filter((x) => x === id || cur.includes(x));
}

export const optionPrice = (o: { id: string; price: Minor }, now: PriceNow) => now.optionPrices[o.id] ?? o.price;

/** Price of one unit now: a size carries the full price; choices and extras add to it. */
export function unitPrice(p: SnapshotProduct, sel: Record<string, string[]>, now: PriceNow): number {
  const size = p.optionGroups.find((g) => g.kind === "size" && g.options.length);
  const picked = size?.options.find((o) => sel[size.id]?.includes(o.id));
  let total = picked ? optionPrice(picked, now) : (now.base ?? 0);
  for (const g of p.optionGroups) {
    if (g === size) continue;
    for (const o of g.options) if (sel[g.id]?.includes(o.id)) total += optionPrice(o, now);
  }
  return total;
}

/** Two lines are the same dish with the same picks (they merge on the Order). */
export const sameLine = (a: OrderLine, b: OrderLine) => a.pid === b.pid && JSON.stringify(a.sel) === JSON.stringify(b.sel);
