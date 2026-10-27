import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { POS_ADAPTERS, detectPos, readFoodicsMenu, writeFoodicsPrices } from "@menu/importer";

/** Foodics products exports (.csv): read the products, and write prices back without touching anything else. */
const sample = new Uint8Array(readFileSync(fileURLToPath(new URL("./foodics-sample.csv", import.meta.url))));
const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(sample);

describe("Foodics products export", () => {
  it("reads every product with its names, price, state and channel", () => {
    const m = readFoodicsMenu(sample);
    expect(m.products).toHaveLength(55);
    expect(m.products[0]).toMatchObject({ id: "a2f6eaa1-5418-4a8e-8086-78389946a66b", sku: "sk-1189", nameEn: "Machine", nameAr: "ماشين", price: 40, active: true, channel: null });
    expect(m.products[0]!.descriptionEn).toMatch(/^Choose your favorite fountain drink: Coca-Cola, /);
    expect(m.products.filter((p) => !p.active)).toHaveLength(8);
    const plus = m.products.find((p) => p.id === "a28623e1-8fc6-4439-98ee-d00f269f1d39")!;
    expect(plus).toMatchObject({ price: 395, channel: { id: "breadfast", baseName: "Mabroom Plus", baseNameAr: "مبروم بلاس" } });
  });

  it("turns products into one price every branch charges, and Breadfast rows into Breadfast prices", () => {
    const m = POS_ADAPTERS.foodics!.read(sample);
    expect(m.provider).toBe("foodics");
    expect(m.priceLists).toEqual([
      { id: "price", name: "Foodics price", allBranches: true, channel: "dine_in" },
      { id: "breadfast", name: "Foodics Breadfast price", allBranches: true, channel: "breadfast" },
    ]);
    expect(m.items).toHaveLength(55);
    // A Breadfast row with no plain row of its own is the dish, named without the suffix.
    expect(m.items.find((i) => i.code === "a28623e1-8fc6-4439-98ee-d00f269f1d39")).toMatchObject({ name: "مبروم بلاس", nameEn: "Mabroom Plus" });
    expect(m.prices).toContainEqual({ listId: "breadfast", itemCode: "a28623e1-8fc6-4439-98ee-d00f269f1d39", price: 395 });
    expect(m.prices).toContainEqual({ listId: "price", itemCode: "a2f6eaa1-5418-4a8e-8086-78389946a66b", price: 40 });
    expect(m.items.filter((i) => i.hidden)).toHaveLength(8);
  });

  it("puts a Breadfast row's price on the plain dish when the file has both", () => {
    const csv = "id,name,sku,price,name_localized\nA,Kofta,s1,100,كفتة\nB,Kofta - Breadfast,s2,120,كفتة - بريدفاست\n";
    const file = new TextEncoder().encode(csv);
    const m = POS_ADAPTERS.foodics!.read(file);
    expect(m.items.map((i) => i.code)).toEqual(["A"]);
    expect(m.prices).toEqual([
      { listId: "price", itemCode: "A", price: 100 },
      { listId: "breadfast", itemCode: "A", price: 120 },
    ]);
    const r = writeFoodicsPrices(file, [
      { listId: "price", itemCode: "A", price: 110 },
      { listId: "breadfast", itemCode: "A", price: 132.5 },
      { listId: "talabat", itemCode: "A", price: 140 },
    ]);
    expect(new TextDecoder().decode(r.file)).toBe("id,name,sku,price,name_localized\nA,Kofta,s1,110,كفتة\nB,Kofta - Breadfast,s2,132.5,كفتة - بريدفاست\n");
    expect(r.skipped).toEqual([{ listId: "talabat", itemCode: "A", price: 140, reason: "Product not in the file" }]);
  });

  it("writes new prices into the original file and changes nothing else", () => {
    expect(writeFoodicsPrices(sample, []).file).toEqual(sample);
    const r = writeFoodicsPrices(sample, [
      { listId: "price", itemCode: "a2f6eaa1-5418-4a8e-8086-78389946a66b", price: 45 },
      { listId: "breadfast", itemCode: "a28623e1-8fc6-4439-98ee-d00f269f1d39", price: 410.75 },
      { listId: "price", itemCode: "not-a-product", price: 1 },
    ]);
    expect(r.written).toHaveLength(2);
    expect(r.skipped).toHaveLength(1);
    const out = new TextDecoder("utf-8", { ignoreBOM: true }).decode(r.file);
    expect([...r.file.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(out).toBe(
      text
        .replace(/(a2f6eaa1-5418-4a8e-8086-78389946a66b,Machine,sk-1189,dri,,No,Yes,No,)40,/, "$145,")
        .replace(/(a28623e1-8fc6-4439-98ee-d00f269f1d39,"Mabroom Plus - Breadfast",sk-1135,bxs,,No,Yes,No,)395,/, "$1410.75,"),
    );
    const before = readFoodicsMenu(sample).products;
    const after = readFoodicsMenu(r.file).products;
    expect(after.map((p) => p.price)).toEqual(before.map((p) => (p.id.startsWith("a2f6eaa1") ? 45 : p.id.startsWith("a28623e1") ? 410.75 : p.price)));
  });

  it("recognises a Foodics file by its columns", () => {
    expect(detectPos(sample, "products.csv")).toBe("foodics");
    expect(detectPos(new TextEncoder().encode("a,b,c\n1,2,3\n"), "products.csv")).toBeNull();
  });

  it("refuses a CSV without Foodics' columns", () => {
    expect(() => readFoodicsMenu(new TextEncoder().encode("a,b\n1,2\n"))).toThrow(/no id, name, price column/);
  });
});
