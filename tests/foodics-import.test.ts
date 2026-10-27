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

type Catalog = { products: { id: string; name: { en: string; ar: string }; price: number | null }[]; categories: { name: { en: string; ar: string }; productIds: string[] }[] };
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
    // Unknown products are proposed as new dishes, for the person to confirm.
    expect(item("p4")).toMatchObject({ match: null, create: true, nameEn: "Something New" });
  });

  it("applies the prices: master price and Breadfast prices at every branch", async () => {
    const before = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog`);
    await owner("POST", `/imports/${job.id}/accept`, { links: {} });
    const after = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog`);
    expect(dish(after, "شوربة خضار").price).toBe(8200);
    expect(dish(after, "شوربة عدس").price).toBe(12000);
    // The unknown product is added, in an "Other" section, at both branches the file prices it for.
    expect(after.products.length).toBe(before.products.length + 1);
    const added = dish(after, "صنف لا يوجد في المنيو");
    expect(added).toMatchObject({ name: { en: "Something New", ar: "صنف لا يوجد في المنيو" }, price: 1000 });
    expect(after.categories.find((c) => c.name.en === "Other")!.productIds).toContain(added.id);
    for (const b of [seed.branchA, seed.branchB]) {
      const rows = await owner<{ id: string; active: boolean; priceOverride: number | null }[]>("GET", `/branches/${b.id}/products`);
      expect(rows.find((r) => r.id === added.id)).toMatchObject({ active: true, priceOverride: null });
    }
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

  it("names the slot and file of a file put under the wrong export", async () => {
    const form = new FormData();
    const add = (slot: string, name: string, as = name) => form.set(slot, new File([readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)))], as));
    add("products", files.products);
    add("modifiers", files.productModifiers, "Foodics product modifier exprt.csv");
    const res = await api.request(`/api/brands/${seed.brandId}/imports`, { method: "POST", body: form, headers: { authorization: `Bearer ${ownerToken}` } });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; fileProblems: { slot: string; fileName: string; looksLike: string }[] };
    expect(body.fileProblems).toEqual([expect.objectContaining({ slot: "modifiers", fileName: "Foodics product modifier exprt.csv", looksLike: "productModifiers" })]);
    expect(body.error).toMatch(/Modifiers/);
  });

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

describe("Foodics first import into an empty brand", () => {
  const files = { products: "foodics-sample.csv", categories: "foodics-categories.csv", modifiers: "foodics-modifiers.csv", modifierOptions: "foodics-modifier-options.csv", productModifiers: "foodics-product-modifiers.csv" };
  type Full = { products: { id: string; name: { en: string; ar: string }; price: number | null; optionGroups: { name: { en: string }; min?: number | null; max?: number | null; options: unknown[] }[] }[]; categories: { id: string; name: { en: string; ar: string }; productIds: string[] }[] };
  let brandId: string;
  let branchIds: string[];
  let photo: { productId: string; url: string };
  const upload = async () => {
    const form = new FormData();
    for (const [slot, name] of Object.entries(files)) form.set(slot, new File([readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)))], name));
    return owner<typeof job>("POST", `/brands/${brandId}/imports`, form);
  };
  const plusCode = "a28623e1-8fc6-4439-98ee-d00f269f1d39";
  const skipped = "a2d2c879-5450-40a3-ad27-3954e68eb4b8"; // Schweppes Gold Peach

  beforeAll(async () => {
    brandId = (await owner<{ id: string }>("POST", "/brands", { slug: "mabroom-new", nameEn: "Mabroom New", nameAr: "مبروم جديد" })).id;
    branchIds = [];
    for (const slug of ["new-a", "new-b"]) branchIds.push((await owner<{ id: string }>("POST", `/brands/${brandId}/branches`, { slug, nameEn: slug, nameAr: slug })).id);
  });

  it("proposes every active product as a new dish, with its choices", async () => {
    job = await upload();
    const dishes = job.preview.items.filter((i) => i.role === "dish");
    expect(dishes.length).toBeGreaterThan(5);
    expect(dishes.every((i) => !i.match)).toBe(true);
    // Products switched off in Foodics are left for the person to add if they want.
    expect(dishes.filter((i) => !i.create).map((i) => i.name)).toContain("حواوشي مبروم او جي");
    expect(dishes.filter((i) => i.create).length).toBeGreaterThan(20);
    const plus = job.preview.newGroups.filter((g) => g.productId === `new:${plusCode}`);
    expect(plus.map((g) => g.nameEn)).toEqual(["Dips", "Sandwich", "Chips (Box 4)", "Drinks", "Dessert"]);
  });

  it("adds the dishes the person keeps, in the POS sections, on at every branch", async () => {
    const keep = job.preview.items.filter((i) => i.create && i.code !== skipped).map((i) => i.code);
    const r = await owner<{ created: number; categoriesCreated: number; groupsAdded: number; photos: { productId: string; url: string }[] }>("POST", `/imports/${job.id}/accept`, { create: keep });
    // Every new dish whose Foodics product has a photo is offered for copying.
    expect(r.photos.length).toBeGreaterThan(20);
    expect(r.photos.every((p) => p.url.startsWith("https://foodics-console-production.s3.eu-west-1.amazonaws.com/"))).toBe(true);
    photo = r.photos[0]!;
    expect(r.created).toBe(keep.length);
    expect(r.categoriesCreated).toBeGreaterThan(0);
    expect(r.groupsAdded).toBeGreaterThan(4);
    const catalog = await owner<Full>("GET", `/brands/${brandId}/catalog`);
    expect(catalog.products).toHaveLength(keep.length);
    expect(catalog.products.find((p) => p.name.ar === "شويبس جولد خوخ")).toBeUndefined();
    // Sold on Breadfast only: no dine-in price yet, and its Breadfast price kept.
    const plus = catalog.products.find((p) => p.name.en === "Mabroom Plus")!;
    expect(plus.price).toBeNull();
    const channel = await owner<{ rows: { productId: string; optionId: string; prices: Record<string, number> }[] }>("GET", `/branches/${branchIds[0]}/channel-prices`);
    expect(channel.rows.find((x) => x.productId === plus.id && !x.optionId)!.prices.breadfast).toBe(39500);
    expect(plus.optionGroups.find((g) => g.name.en === "Sandwich")).toMatchObject({ min: 4, max: 4 });
    // Every dish sits in a section named like its Foodics category, in both languages.
    expect(catalog.categories.find((c) => c.name.ar === "ساندوتشات")!.name.en).toBe("Sandwiches");
    const placed = new Set(catalog.categories.flatMap((c) => c.productIds));
    expect(catalog.products.every((p) => placed.has(p.id))).toBe(true);
    for (const b of branchIds) {
      const rows = await owner<{ id: string; active: boolean }[]>("GET", `/branches/${b}/products`);
      expect(rows.every((r) => r.active)).toBe(true);
    }
  });

  it("only offers what's new the next time, and never adds a dish twice", async () => {
    // A section an earlier import left without its English name gets it back.
    const drinks = (await owner<Full>("GET", `/brands/${brandId}/catalog`)).categories.find((c) => c.name.ar === "مشروبات")!;
    await owner("PATCH", `/categories/${drinks.id}`, { nameEn: "" });
    job = await upload();
    const proposed = job.preview.items.filter((i) => i.create).map((i) => i.code);
    expect(proposed).toEqual([skipped]);
    expect(job.preview.items.filter((i) => i.role === "dish" && i.match).every((i) => i.match!.how === "pos_ref")).toBe(true);
    expect(job.preview.items.filter((i) => i.match).length).toBeGreaterThan(20);
    const r = await owner<{ created: number; groupsAdded: number }>("POST", `/imports/${job.id}/accept`, {});
    expect(r).toMatchObject({ created: 1, groupsAdded: 0 });
    const catalog = await owner<Full>("GET", `/brands/${brandId}/catalog`);
    expect(catalog.products.filter((p) => p.name.ar === "شويبس جولد خوخ")).toHaveLength(1);
    expect(catalog.categories.find((c) => c.id === drinks.id)!.name.en).toBe("Drinks");
  });

  it("hands the dashboard a Foodics photo, and nothing from anywhere else", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 1, 8, 2, 0, 0, 0]);
    const asked: string[] = [];
    const redirects: (string | undefined)[] = [];
    const photos = createApi({
      db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer: new MemoryMailer(), appBaseUrl: "http://app.local",
      // Cloudflare Workers reject redirect: "error", so the fetch must ask for "manual".
      photoFetch: (async (url: string, init?: RequestInit) => (asked.push(url), redirects.push(init?.redirect), url.endsWith("moved.jpg") ? new Response(null, { status: 302, headers: { location: "https://evil.example/a.jpg" } }) : new Response(png))) as unknown as typeof fetch,
    });
    const get = (url: string) => photos.request(`/api/products/${photo.productId}/pos-photo?url=${encodeURIComponent(url)}`, { headers: { authorization: `Bearer ${ownerToken}` } });
    const ok = await get(photo.url);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(png);
    for (const bad of ["http://foodics-console-production.s3.eu-west-1.amazonaws.com/a.jpg", "https://evil.example/a.jpg", "https://169.254.169.254/latest", "https://foodics-x.s3.amazonaws.com.evil.example/a.jpg"]) expect((await get(bad)).status).toBe(400);
    expect(asked).toEqual([photo.url]);
    expect(redirects).toEqual(["manual"]);
    // A Foodics link that redirects elsewhere is refused, not followed.
    expect((await get("https://foodics-console-production.s3.eu-west-1.amazonaws.com/moved.jpg")).status).toBe(502);
  });

  it("lists the photos still to copy later, so a copy cut short can be finished", async () => {
    const left = await owner<{ photos: { productId: string; url: string }[] }>("GET", `/brands/${brandId}/pos-photos`);
    expect(left.photos.length).toBeGreaterThan(20);
    expect(left.photos).toContainEqual(photo);
    await owner("PATCH", `/products/${photo.productId}`, { imageUrl: "https://example.com/own.jpg" });
    const after = await owner<{ photos: { productId: string }[] }>("GET", `/brands/${brandId}/pos-photos`);
    expect(after.photos.map((p) => p.productId)).not.toContain(photo.productId);
    expect(after.photos).toHaveLength(left.photos.length - 1);
    await owner("PATCH", `/products/${photo.productId}`, { imageUrl: null });
  });

  it("doesn't offer photos for dishes that already have one, or when the person says no", async () => {
    await owner("PATCH", `/products/${photo.productId}`, { imageUrl: "https://example.com/own.jpg" });
    job = await upload();
    const r = await owner<{ photos: { productId: string }[] }>("POST", `/imports/${job.id}/accept`, {});
    expect(r.photos.map((p) => p.productId)).not.toContain(photo.productId);
    expect(r.photos.length).toBeGreaterThan(20);
    job = await upload();
    expect((await owner<{ photos: unknown[] }>("POST", `/imports/${job.id}/accept`, { photos: false })).photos).toEqual([]);
  });
});

describe("Foodics price tags", () => {
  const files = {
    products: "foodics-sample.csv", categories: "foodics-categories.csv", modifiers: "foodics-modifiers.csv", modifierOptions: "foodics-modifier-options.csv", productModifiers: "foodics-product-modifiers.csv",
    priceTags: "foodics-price-tags.csv", priceTagProducts: "foodics-price-tag-products.csv", priceTagOptions: "foodics-price-tag-options.csv",
  };
  const TALABAT = "a1d0fcd8-9c49-4679-80cd-93d67c4c4d11";
  let brandId: string;
  let branchIds: string[];
  const kuftaCode = "a1c0e3cf-f0d0-43dc-af83-2a8dcdf4fd32";

  beforeAll(async () => {
    brandId = (await owner<{ id: string }>("POST", "/brands", { slug: "mabroom-tags", nameEn: "Mabroom Tags", nameAr: "مبروم علامات" })).id;
    branchIds = [];
    for (const slug of ["tags-a", "tags-b"]) branchIds.push((await owner<{ id: string }>("POST", `/brands/${brandId}/branches`, { slug, nameEn: slug, nameAr: slug })).id);
    const form = new FormData();
    for (const [slot, name] of Object.entries(files)) form.set(slot, new File([readFileSync(fileURLToPath(new URL(`./${name}`, import.meta.url)))], name));
    job = await owner<typeof job>("POST", `/brands/${brandId}/imports`, form);
  });

  it("lists each price tag with the channel it guessed, and the person can change it", async () => {
    expect(job.preview.lists.find((l) => l.listId === TALABAT)).toMatchObject({ allBranches: true, channel: "talabat" });
    expect(item(kuftaCode)!.prices.talabat).toEqual({ [branchIds[0]!]: 12000, [branchIds[1]!]: 12000 });
    job = await owner<typeof job>("PUT", `/imports/${job.id}/pos-lists`, { lists: [{ listId: TALABAT, branchId: null, channel: "careem" }] });
    expect(item(kuftaCode)!.prices.careem).toEqual({ [branchIds[0]!]: 12000, [branchIds[1]!]: 12000 });
    expect(item(kuftaCode)!.prices.talabat).toBeUndefined();
    job = await owner<typeof job>("PUT", `/imports/${job.id}/pos-lists`, { lists: [{ listId: TALABAT, branchId: null, channel: "talabat" }] });
  });

  it("stores the tag prices as channel prices, and exports them back into the tag file", async () => {
    await owner("POST", `/imports/${job.id}/accept`, {});
    const catalog = await owner<Catalog>("GET", `/brands/${brandId}/catalog`);
    const kufta = catalog.products.find((p) => p.name.en === "Kufta (18 cm)")!.id;
    for (const b of branchIds) {
      const r = await owner<{ rows: { productId: string; optionId: string; prices: Record<string, number> }[] }>("GET", `/branches/${b}/channel-prices`);
      expect(r.rows.find((x) => x.productId === kufta && !x.optionId)!.prices).toMatchObject({ talabat: 12000, breadfast: 11500 });
      await owner("PUT", `/branches/${b}/channel-prices`, { changes: [{ productId: kufta, channel: "talabat", price: 12500 }] });
    }
    const res = await api.request(`/api/pos/foodics/export?brandId=${brandId}&file=priceTagProducts`, { headers: { authorization: `Bearer ${ownerToken}` } });
    expect(res.status).toBe(200);
    const out = new TextDecoder().decode(await res.arrayBuffer());
    expect(out).toContain(`${TALABAT},up-talabat,,"Kufta (18 cm)","كفتة (١٨ سم)",sk-0001,125`);
  });
});
