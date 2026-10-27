import type { PosDuplicateSet, PosItem, PosMenu } from "./pos";
import { commonPrice } from "./posPreview";

/**
 * Merging repeated choice categories: the person decides per set whether to merge, and which price a
 * merged option takes when its copies were priced differently. Missing decisions merge, at the price
 * most copies have.
 */
export interface PosMergeChoice {
  merge: boolean;
  /** Price (major units) per merged option, by the option's first code. */
  prices?: Record<string, number>;
}
export type PosMerges = Record<string, PosMergeChoice>;

/** The price a merged option takes: the person's pick, else the one most copies have. */
export const mergedPrice = (o: PosDuplicateSet["options"][number], choice?: PosMergeChoice) =>
  choice?.prices?.[o.codes[0]!] ?? commonPrice(o.prices.filter((p): p is number => p !== null));

/**
 * The menu with merged sets folded into their first category: one option per name (the first copy's
 * code, the other copies become aliases of it), and each item offering the set once, picking as many
 * as all its copies together ("1st" + "2nd" + "3rd" + "4th Sandwich" → pick 4).
 */
export function applyMerges(menu: PosMenu, merges: PosMerges = {}): PosMenu {
  const sets = (menu.duplicates ?? []).filter((s) => merges[s.id]?.merge !== false);
  if (!sets.length) return menu;
  const aliases: Record<string, string> = { ...menu.aliases };
  const primaryOf = new Map<string, string>();
  const newPrice = new Map<string, number | null>();
  const rename = new Map<string, PosDuplicateSet>();
  for (const s of sets) {
    rename.set(s.id, s);
    for (const c of s.categoryCodes.slice(1)) primaryOf.set(c, s.id);
    for (const o of s.options) {
      for (const c of o.codes.slice(1)) aliases[c] = o.codes[0]!;
      newPrice.set(o.codes[0]!, mergedPrice(o, merges[s.id]));
    }
  }
  const items: PosItem[] = [];
  for (const i of menu.items) {
    if (aliases[i.code]) continue;
    if (!i.choiceCategories.some((c) => primaryOf.has(c) || rename.has(c))) {
      items.push(i);
      continue;
    }
    const cats: string[] = [];
    const rules: NonNullable<PosItem["choiceRules"]> = {};
    for (const c of i.choiceCategories) {
      const to = primaryOf.get(c) ?? c;
      const r = i.choiceRules?.[c];
      if (!cats.includes(to)) cats.push(to);
      if (!r) continue;
      const had = rules[to];
      rules[to] = had ? { min: had.min + r.min, max: had.max === null || r.max === null ? null : had.max + r.max } : { ...r };
    }
    items.push({ ...i, choiceCategories: cats, ...(i.choiceRules ? { choiceRules: rules } : {}) });
  }
  return {
    ...menu,
    categories: menu.categories
      .filter((c) => !primaryOf.has(c.code))
      .map((c) => {
        const s = rename.get(c.code);
        return s ? { ...c, name: s.mergedName, ...(s.mergedNameEn ? { nameEn: s.mergedNameEn } : {}) } : c;
      }),
    items,
    prices: menu.prices.filter((p) => !aliases[p.itemCode]).map((p) => (newPrice.has(p.itemCode) ? { ...p, price: newPrice.get(p.itemCode)! } : p)),
    aliases,
  };
}
