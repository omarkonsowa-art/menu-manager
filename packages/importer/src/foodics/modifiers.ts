import type { PosDuplicateSet, PosMenu } from "../pos";
import { normalizeArabic } from "../deyafa/match";
import type { FoodicsProduct } from "./foodics";
import { modifierKey, skuKey, type FoodicsModifier, type FoodicsModifierOption, type FoodicsProductModifier } from "./files";
import { FOODICS_PRICE_LIST } from "./foodics";

/**
 * Adds Foodics modifiers to a menu read from the products file: each modifier is a choice category,
 * its options are items of that category priced at every branch, and each product offers the
 * modifiers the product modifiers file links to it, with that link's pick rules.
 */
export function addFoodicsModifiers(
  menu: PosMenu,
  products: FoodicsProduct[],
  modifiers: FoodicsModifier[],
  opts: FoodicsModifierOption[],
  links: FoodicsProductModifier[],
): PosMenu {
  // Category code for each way a modifier is named (by reference, and by name).
  const codeOf = new Map<string, string>();
  const cats = new Map<string, { code: string; name: string; nameEn: string }>();
  const register = (key: string, code: string, nameAr: string, nameEn: string) => {
    if (!codeOf.has(key)) codeOf.set(key, code);
    if (!cats.has(code)) cats.set(code, { code, name: nameAr || nameEn, nameEn });
  };
  for (const m of modifiers) {
    const code = `mod:${m.id}`;
    if (m.reference) register(modifierKey(m.reference, m.nameEn), code, m.nameAr, m.nameEn);
    register(modifierKey("", m.nameEn), code, m.nameAr, m.nameEn);
  }
  const catFor = (reference: string, name: string, nameAr: string) => {
    const key = modifierKey(reference, name);
    const code = codeOf.get(key) ?? codeOf.get(modifierKey("", name)) ?? `mod:${key}`;
    register(key, code, nameAr, name);
    return code;
  };

  const items = [...menu.items];
  const prices = [...menu.prices];
  for (const o of opts) {
    const cat = catFor(o.modifierReference, o.modifierName, o.modifierNameAr);
    items.push({ code: o.id, name: o.nameAr || o.nameEn, nameEn: o.nameEn, categoryCode: cat, choiceCategories: [], choiceRequired: false, maxChoices: null, hidden: !o.active, placeholder: false });
    prices.push({ listId: FOODICS_PRICE_LIST, itemCode: o.id, price: o.price });
  }

  // A product's item: its own, or the plain dish a "- Breadfast" row prices.
  const itemCodes = new Set(menu.items.map((i) => i.code));
  const plainByName = new Map(products.filter((p) => !p.channel).map((p) => [p.nameEn.toLowerCase(), p.id]));
  const itemOfSku = new Map<string, string>();
  for (const p of products) {
    if (!p.sku) continue;
    const code = itemCodes.has(p.id) ? p.id : p.channel ? plainByName.get(p.channel.baseName.toLowerCase()) : undefined;
    if (code) itemOfSku.set(skuKey(p.sku), code);
  }
  const byCode = new Map(items.map((i, n) => [i.code, n]));
  for (const l of links) {
    const code = itemOfSku.get(skuKey(l.productSku));
    if (!code) continue;
    const n = byCode.get(code)!;
    const it = items[n]!;
    const cat = catFor(l.modifierReference, l.modifierName, l.modifierNameAr);
    if (it.choiceCategories.includes(cat)) continue;
    items[n] = { ...it, choiceCategories: [...it.choiceCategories, cat], choiceRules: { ...it.choiceRules, [cat]: { min: l.min, max: l.max } } };
  }

  const choiceCats = [...cats.values()].map((c) => ({ ...c, choice: true }));
  const withMods: PosMenu = { ...menu, categories: [...menu.categories, ...choiceCats], items, prices };
  return { ...withMods, duplicates: duplicateCategories(withMods) };
}

const optionKey = (name: string, nameEn: string | undefined) => (nameEn?.trim().toLowerCase() || normalizeArabic(name)).replace(/\s+/g, " ");

/** "1st Sandwich" → "Sandwich"; "السندوتش الاول" → "السندوتش". */
export function withoutOrdinal(name: string): string {
  const out = name
    .replace(/^\s*\d+\s*(st|nd|rd|th)\b\s*/i, "")
    .replace(/^\s*(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+/i, "")
    .replace(/\s+(ال)?(اول|أول|الأول|ثاني|ثانى|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر)\s*$/, "")
    .trim();
  return out || name;
}

/** Choice categories with exactly the same options (two or more), as sets to offer merging. */
export function duplicateCategories(menu: PosMenu): PosDuplicateSet[] {
  const price = new Map(menu.prices.filter((p) => p.listId === FOODICS_PRICE_LIST).map((p) => [p.itemCode, p.price]));
  const choice = menu.categories.filter((c) => c.choice);
  const optionsOf = new Map(choice.map((c) => [c.code, menu.items.filter((i) => i.categoryCode === c.code)]));
  const bySignature = new Map<string, typeof choice>();
  for (const c of choice) {
    const keys = optionsOf.get(c.code)!.map((i) => optionKey(i.name, i.nameEn));
    // Two options with one name inside a category can't be told apart, so such a category isn't offered.
    if (keys.length < 2 || new Set(keys).size !== keys.length) continue;
    const sig = [...keys].sort().join("\n");
    bySignature.set(sig, [...(bySignature.get(sig) ?? []), c]);
  }
  const sets: PosDuplicateSet[] = [];
  for (const group of bySignature.values()) {
    if (group.length < 2) continue;
    const ordered = [...group].sort((a, b) => (a.nameEn ?? a.name).localeCompare(b.nameEn ?? b.name, "en", { numeric: true }));
    const first = optionsOf.get(ordered[0]!.code)!;
    sets.push({
      id: ordered[0]!.code,
      categoryCodes: ordered.map((c) => c.code),
      categoryNames: ordered.map((c) => c.name),
      mergedName: withoutOrdinal(ordered[0]!.name),
      ...(ordered[0]!.nameEn ? { mergedNameEn: withoutOrdinal(ordered[0]!.nameEn) } : {}),
      options: first.map((o) => {
        const k = optionKey(o.name, o.nameEn);
        const copies = ordered.map((c) => optionsOf.get(c.code)!.find((x) => optionKey(x.name, x.nameEn) === k)!);
        return { name: o.name, ...(o.nameEn ? { nameEn: o.nameEn } : {}), codes: copies.map((x) => x.code), prices: copies.map((x) => price.get(x.code) ?? null) };
      }),
    });
  }
  return sets;
}
