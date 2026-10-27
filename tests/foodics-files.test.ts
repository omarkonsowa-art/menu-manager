import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  FoodicsFilesError, POS_ADAPTERS, applyMerges, bundleFoodics, foodicsFileKind, packFoodics, readFoodicsMenu, unpackFoodics,
  type FoodicsFileKind, type PosMenu,
} from "@menu/importer";

/** Foodics menus come as five exports (products, categories, modifiers, modifier options and product modifiers), plus three optional price tag exports. */
const FILES: Record<FoodicsFileKind, string> = {
  products: "foodics-sample.csv",
  categories: "foodics-categories.csv",
  modifiers: "foodics-modifiers.csv",
  modifierOptions: "foodics-modifier-options.csv",
  productModifiers: "foodics-product-modifiers.csv",
  priceTags: "foodics-price-tags.csv",
  priceTagProducts: "foodics-price-tag-products.csv",
  priceTagOptions: "foodics-price-tag-options.csv",
};
const read = (n: string) => ({ name: n, data: new Uint8Array(readFileSync(fileURLToPath(new URL(`./${n}`, import.meta.url)))) });
const all = () => Object.values(FILES).map(read);
const menuOf = (files = all()) => POS_ADAPTERS.foodics!.read(packFoodics(bundleFoodics(files)));
const item = (m: PosMenu, en: string) => m.items.find((i) => i.nameEn === en)!;
const rulesByName = (m: PosMenu, en: string) => {
  const i = item(m, en);
  return Object.fromEntries(Object.entries(i.choiceRules ?? {}).map(([c, r]) => [m.categories.find((x) => x.code === c)!.nameEn, r]));
};

describe("Foodics exports", () => {
  it("tells each export apart by its columns", () => {
    for (const [kind, name] of Object.entries(FILES)) expect(foodicsFileKind(read(name).data)).toBe(kind);
  });

  it("keeps every file byte for byte in one stored bundle", () => {
    const b = bundleFoodics(all());
    const back = unpackFoodics(packFoodics(b));
    for (const kind of Object.keys(FILES) as FoodicsFileKind[]) expect(back[kind]).toEqual(b[kind]);
    // A products file stored on its own, before bundles, still reads.
    expect(Object.keys(unpackFoodics(read(FILES.products).data))).toEqual(["products"]);
  });

  it("refuses a bundle without products, two files of one kind, or a file in the wrong slot", () => {
    expect(() => bundleFoodics([read(FILES.categories)])).toThrow(/products export/);
    expect(() => bundleFoodics([read(FILES.products), read(FILES.products)])).toThrow(/same kind/);
    expect(() => bundleFoodics([{ kind: "productModifiers", ...read(FILES.categories) }])).toThrow(/product_sku/);
  });

  it("names the file and slot of every file that can't be used, and where it belongs", () => {
    const wrong = { kind: "modifiers" as const, ...read(FILES.productModifiers), name: "Foodics product modifier exprt.csv" };
    const dup = { kind: "categories" as const, ...read(FILES.categories) };
    let err: unknown;
    try {
      bundleFoodics([read(FILES.products), wrong, dup, { ...read(FILES.categories), name: "again.csv" }]);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(FoodicsFilesError);
    const [modifiers, same] = (err as FoodicsFilesError).problems;
    expect(modifiers).toMatchObject({ slot: "modifiers", fileName: "Foodics product modifier exprt.csv", looksLike: "productModifiers" });
    expect(modifiers!.missing!.length).toBeGreaterThan(0);
    expect(modifiers!.message).toMatch(/"Foodics product modifier exprt\.csv" \(in Modifiers\).*put it under Product modifiers/);
    expect(same).toMatchObject({ fileName: "again.csv", sameAs: FILES.categories });
  });

  it("reads category names, modifiers as choices with their options, and each product's pick rules", () => {
    const m = menuOf();
    expect(m.categories).toContainEqual({ code: "dri", name: "مشروبات", nameEn: "Drinks" });
    expect(m.categories.filter((c) => c.choice)).toHaveLength(13);
    // 55 products and 110 options.
    expect(m.items).toHaveLength(165);
    const coke = item(m, "Coke");
    expect(coke).toMatchObject({ name: "كولا", categoryCode: "mod:a2f6ed67-1b22-416f-97b8-4af28c5e1f1a" });
    expect(m.prices).toContainEqual({ listId: "price", itemCode: coke.code, price: 0 });
    expect(rulesByName(m, "Machine")).toEqual({ "Pick You'r Flavor": { min: 1, max: 1 } });
    expect(rulesByName(m, "Mabroom Plus")["1st Sandwich"]).toEqual({ min: 1, max: 1 });
    expect(rulesByName(m, "Mabroom Plus")["Drinks"]).toEqual({ min: 0, max: 2 });
  });

  it("finds the sandwich choices repeated six times, with the copies that are priced differently", () => {
    const [set, ...rest] = menuOf().duplicates!;
    expect(rest).toEqual([]);
    expect(set!.categoryNames).toEqual(["السندوتش الاول", "السندوتش الثاني", "السندوتش الثالث", "السندوتش الرابع", "السندوتش الخامس", "السندوتش السادس"]);
    expect([set!.mergedName, set!.mergedNameEn]).toEqual(["السندوتش", "Sandwich"]);
    expect(set!.options).toHaveLength(13);
    const differ = set!.options.filter((o) => new Set(o.prices).size > 1).map((o) => [o.nameEn, o.prices]);
    expect(differ).toEqual([
      ["Hawawshi Mabroom OG", [50, 60, 50, 50, 50, 50]],
      ["Mini Hawawshi", [15, 0, 0, 0, 0, 0]],
      ["Basterma & Cheese (18 cm)", [10, 15, 15, 15, 15, 10]],
    ]);
  });

  it("merges repeated choices into one, picking as many as the copies together", () => {
    const m = menuOf();
    const set = m.duplicates![0]!;
    const merged = applyMerges(m);
    expect(Object.keys(merged.aliases!)).toHaveLength(13 * 5);
    expect(merged.categories.filter((c) => c.choice)).toHaveLength(8);
    expect(merged.categories.find((c) => c.code === set.id)).toMatchObject({ name: "السندوتش", nameEn: "Sandwich" });
    expect(rulesByName(merged, "Mabroom Plus").Sandwich).toEqual({ min: 4, max: 4 });
    expect(rulesByName(merged, "Lamet Mabroom").Sandwich).toEqual({ min: 6, max: 6 });
    expect(rulesByName(merged, "Mabroom 3ala Adak").Sandwich).toEqual({ min: 2, max: 2 });
    // The price most copies have, unless the person picks another.
    const og = set.options.find((o) => o.nameEn === "Hawawshi Mabroom OG")!;
    const priceOf = (x: PosMenu) => x.prices.find((p) => p.itemCode === og.codes[0])!.price;
    expect(priceOf(merged)).toBe(50);
    expect(priceOf(applyMerges(m, { [set.id]: { merge: true, prices: { [og.codes[0]!]: 60 } } }))).toBe(60);
    expect(applyMerges(m, { [set.id]: { merge: false } })).toBe(m);
  });

  it("writes option prices into the modifier options file only", () => {
    const stored = packFoodics(bundleFoodics(all()));
    const options = read(FILES.modifierOptions).data;
    const r = POS_ADAPTERS.foodics!.write(stored, [{ listId: "price", itemCode: "a2a0afe0-ca0c-4981-864f-c231c53f8b4a", price: 35 }], "modifierOptions");
    expect(r.fileName).toBe(FILES.modifierOptions);
    expect(new TextDecoder().decode(r.file)).toBe(new TextDecoder().decode(options).replace("Avocado,sk-1145,32,", "Avocado,sk-1145,35,"));
    expect(readFoodicsMenu(POS_ADAPTERS.foodics!.write(stored, []).file).products).toHaveLength(55);
  });
});

describe("Foodics price tags", () => {
  const TALABAT = "a1d0fcd8-9c49-4679-80cd-93d67c4c4d11";
  const BREADFAST = "a2d2587a-4ff6-428a-80e8-0b5c7aa9faff";

  it("are price lists at every branch, on the aggregator's channel", () => {
    const m = menuOf();
    expect(m.priceLists.filter((l) => l.id === TALABAT || l.id === BREADFAST)).toEqual([
      { id: TALABAT, name: "Foodics price tag: up-talabat", allBranches: true, channel: "talabat" },
      { id: BREADFAST, name: "Foodics price tag: Breadfast", allBranches: true, channel: "breadfast" },
    ]);
    const kufta = item(m, "Kufta (18 cm)").code;
    expect(m.prices.filter((p) => p.itemCode === kufta && (p.listId === TALABAT || p.listId === BREADFAST))).toEqual([
      { listId: BREADFAST, itemCode: kufta, price: 115 },
      { listId: TALABAT, itemCode: kufta, price: 120 },
    ]);
    // A "- Breadfast" product with no plain row is its own item, so its tag prices are too.
    const plus = item(m, "Mabroom Plus").code;
    expect(m.prices.find((p) => p.itemCode === plus && p.listId === TALABAT)!.price).toBe(512.5);
    // Modifier options are priced by their SKU.
    const basterma = m.items.find((i) => i.nameEn === "Basterma & Cheese (18 cm)" && m.categories.find((c) => c.code === i.categoryCode)?.nameEn === "4th Sandwich")!.code;
    expect(m.prices.find((p) => p.itemCode === basterma && p.listId === TALABAT)!.price).toBe(130);
  });

  it("are optional, and work without the tags file", () => {
    const without = all().filter((f) => !f.name.includes("price-tag"));
    expect(menuOf(without).priceLists.some((l) => l.id === TALABAT)).toBe(false);
    const noTagsFile = all().filter((f) => f.name !== FILES.priceTags);
    expect(menuOf(noTagsFile).priceLists.find((l) => l.id === TALABAT)).toMatchObject({ channel: "talabat" });
  });

  it("get the platform's prices written back into the tag files", () => {
    const stored = packFoodics(bundleFoodics(all()));
    const m = POS_ADAPTERS.foodics!.read(stored);
    const kufta = item(m, "Kufta (18 cm)").code;
    const out = POS_ADAPTERS.foodics!.write(stored, [{ listId: TALABAT, itemCode: kufta, price: 125 }, { listId: "price", itemCode: kufta, price: 105 }], "priceTagProducts");
    expect(out.written).toEqual([{ listId: TALABAT, itemCode: kufta, price: 125 }]);
    expect(out.fileName).toBe(FILES.priceTagProducts);
    const before = new TextDecoder().decode(read(FILES.priceTagProducts).data);
    expect(new TextDecoder().decode(out.file)).toBe(before.replace('"Kufta (18 cm)","كفتة (١٨ سم)",sk-0001,120', '"Kufta (18 cm)","كفتة (١٨ سم)",sk-0001,125'));
  });
});
