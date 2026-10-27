import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { readFoodicsMenu, type PosImportPreview } from "@menu/importer";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Foodics POS import and export: the products file's one price is every branch's price, "- Breadfast"
 * rows are the Breadfast price of the same dish, and the export writes prices back into the same file.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const csv = [
  "﻿id,name,sku,category_reference,is_active,price,description,image,name_localized,description_localized",
  "p1,Vegetable Soup,sk-1,,Yes,82,,,شوربة خضار,",
  'p2,"Vegetable Soup - Breadfast",sk-2,,Yes,95,,,"شوربة خضار - بريدفاست",',
  "p3,Lentil Soup,sk-3,,No,120,,,شوربة عدس,",
  "p4,Something New,sk-4,,Yes,10,,,صنف لا يوجد في المنيو,",
  "",
].join("\r\n");
const foodics = new TextEncoder().encode(csv);

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let ownerToken: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let job: { id: string; kind: string; preview: PosImportPreview };

type Catalog = { products: { id: string; name: { en: string; ar: string }; price: number | null }[] };
const dish = (c: Catalog, ar: string) => c.products.find((p) => p.name.ar === ar)!;
const item = (code: string) => job.preview.items.find((i) => i.code === code);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  ownerToken = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const form = new FormData();
  form.set("file", new File([foodics], "products.csv"));
  job = await owner<typeof job>("POST", `/brands/${seed.brandId}/imports`, form);
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("Foodics POS import", () => {
  it("reads the file's prices as every branch's dine-in and Breadfast prices", () => {
    expect(job.preview.provider).toBe("foodics");
    expect(job.preview.lists).toEqual([
      { listId: "price", name: "Foodics price", branchId: null, channel: "dine_in", allBranches: true },
      { listId: "breadfast", name: "Foodics Breadfast price", branchId: null, channel: "breadfast", allBranches: true },
    ]);
    const all = (p: number) => ({ [seed.branchA.id]: p, [seed.branchB.id]: p });
    expect(item("p1")).toMatchObject({ match: { how: "name" }, prices: { dine_in: all(8200), breadfast: all(9500) } });
    // The Breadfast row is a price of the soup, not a dish of its own.
    expect(item("p2")).toBeUndefined();
    // Inactive products are matched like any other, as Deyafa's hidden items are.
    expect(item("p3")).toMatchObject({ match: { how: "name" } });
    // Unknown products are listed for review, never created.
    expect(item("p4")!.match).toBeNull();
  });

  it("applies the prices: master price and Breadfast prices at every branch", async () => {
    const before = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog`);
    await owner("POST", `/imports/${job.id}/accept`, { links: {} });
    const after = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog`);
    expect(dish(after, "شوربة خضار").price).toBe(8200);
    expect(dish(after, "شوربة عدس").price).toBe(12000);
    expect(after.products.length).toBe(before.products.length);
    for (const b of [seed.branchA, seed.branchB]) {
      const r = await owner<{ rows: { productId: string; optionId: string; prices: Record<string, number> }[] }>("GET", `/branches/${b.id}/channel-prices`);
      expect(r.rows.find((x) => x.productId === dish(after, "شوربة خضار").id && !x.optionId)!.prices.breadfast).toBe(9500);
    }
  });

  it("exports the platform's prices into the same Foodics file", async () => {
    const catalog = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog`);
    const soup = dish(catalog, "شوربة خضار").id;
    await owner("PATCH", `/products/${soup}`, { price: 8500 });
    for (const b of [seed.branchA, seed.branchB]) await owner("PUT", `/branches/${b.id}/channel-prices`, { changes: [{ productId: soup, channel: "breadfast", price: 9900 }] });
    const res = await api.request("/api/pos/foodics/export", { headers: { authorization: `Bearer ${ownerToken}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const out = new Uint8Array(await res.arrayBuffer());
    expect(new TextDecoder("utf-8", { ignoreBOM: true }).decode(out)).toBe(csv.replace(",82,", ",85,").replace(",95,", ",99,"));
    expect(readFoodicsMenu(out).products.map((p) => p.price)).toEqual([85, 99, 120, 10]);
  });
});

describe("Foodics import with modifiers", () => {
  const files = { products: "foodics-sample.csv", categories: "foodics-categories.csv", modifiers: "foodics-modifiers.csv", modifierOptions: "foodics-modifier-options.csv", productModifiers: "foodics-product-modifiers.csv" };
  type Group = { id: string; kind: string; name: { en: string; ar: string }; min?: number | null; max?: number | null; options: { name: { en: string; ar: string }; price: number }[] };
  let plus: string;

  it("offers each repeated choice once, picking as many as the copies together", async () => {
    plus = (await owner<{ id: string }>("POST", `/brands/${seed.brandId}/products`, { nameEn: "Mabroom Plus", nameAr: "مبروم بلاس", price: 39000 })).id;
    const form = new FormData();
    for (const [slot, name] of Object.entries(files)) form.set(slot, new File([readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)))], name));
    job = await owner<typeof job>("POST", `/brands/${seed.brandId}/imports`, form);
    expect(job.preview.duplicates).toHaveLength(1);
    expect(item("a28623e1-8fc6-4439-98ee-d00f269f1d39")!.match).toMatchObject({ productId: plus, how: "name" });
    const sandwich = job.preview.newGroups.find((g) => g.productId === plus && g.nameEn === "Sandwich")!;
    expect(sandwich).toMatchObject({ nameAr: "السندوتش", kind: "choice", minChoices: 4, maxChoices: 4 });
    expect(sandwich.options).toHaveLength(13);
    expect(job.preview.newGroups.filter((g) => g.productId === plus).map((g) => g.nameEn)).toEqual(["Dips", "Sandwich", "Chips (Box 4)", "Drinks", "Dessert"]);
  });

  it("takes the person's price for a merged choice, and exports it to every copy", async () => {
    const set = job.preview.duplicates![0]!;
    const og = set.options.find((o) => o.nameEn === "Hawawshi Mabroom OG")!;
    job = await owner<typeof job>("PUT", `/imports/${job.id}/pos-merges`, { merges: { [set.id]: { merge: true, prices: { [og.codes[0]!]: 60 } } } });
    expect(item(og.codes[0]!)!.prices.dine_in).toEqual({ [seed.branchA.id]: 6000, [seed.branchB.id]: 6000 });
    await owner("POST", `/imports/${job.id}/accept`, {});

    const catalog = await owner<{ products: { id: string; optionGroups: Group[] }[] }>("GET", `/brands/${seed.brandId}/catalog`);
    const groups = catalog.products.find((p) => p.id === plus)!.optionGroups;
    const sandwich = groups.find((g) => g.name.en === "Sandwich")!;
    expect(sandwich.options.find((o) => o.name.en === "Hawawshi Mabroom OG")!.price).toBe(6000);
    expect(sandwich.options.find((o) => o.name.en === "Mini Hawawshi")!.price).toBe(0);

    const res = await api.request("/api/pos/foodics/export?file=modifierOptions", { headers: { authorization: `Bearer ${ownerToken}` } });
    expect(res.status).toBe(200);
    const out = new TextDecoder().decode(await res.arrayBuffer());
    const priceOf = (sku: string) => out.split("\n").filter((l) => l.includes(`,${sku},`)).map((l) => l.split(`,${sku},`)[1]!.split(",")[0]);
    for (const sku of ["sk-1136-1", "1136-2", "1136-3", "1136-6"]) expect(priceOf(sku)).toEqual(["60"]);
    expect(priceOf("sk-1119")).toEqual(["0"]);
  });
});
