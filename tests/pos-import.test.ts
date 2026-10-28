import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { readDeyafaMenu, type PosImportPreview } from "@menu/importer";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Deyafa POS import and export: the POS file's prices become the catalog's (master price = what most
 * branches charge, overrides for the rest, delivery channels stored per branch), and the export writes
 * the platform's prices back into the same file.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const deyafa = readFileSync(fileURLToPath(new URL("./deyafa-pos-test.xls", import.meta.url)));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let ownerToken: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let job: { id: string; kind: string; preview: PosImportPreview };

type Catalog = { products: { id: string; name: { en: string; ar: string }; price: number | null; posRef: string | null; optionGroups: { id: string; kind: string; name: { ar: string }; min?: number; options: { id: string; name: { ar: string }; price: number }[] }[] }[] };
const dish = (c: Catalog, ar: string) => c.products.find((p) => p.name.ar === ar)!;
const item = (code: string) => job.preview.items.find((i) => i.code === code)!;

const upload = () => {
  const form = new FormData();
  form.set("file", new File([deyafa], "اخر الاسعار.xls"));
  return owner<typeof job>("POST", `/brands/${seed.brandId}/imports`, form);
};

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  ownerToken = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  job = await upload();
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("Deyafa POS import", () => {
  it("assigns price lists to the brand's branches and channels from their names", () => {
    const lists = Object.fromEntries(job.preview.lists.map((l) => [l.listId, [l.branchId, l.channel]]));
    expect(job.kind).toBe("deyafa");
    expect(lists).toEqual({
      "1": [seed.branchA.id, "dine_in"],
      "2": [seed.branchB.id, "dine_in"],
      "3": [seed.branchA.id, "talabat"],
      "4": [seed.branchB.id, "breadfast"],
      // Another brand's list: left for a person to assign.
      "5": [null, "dine_in"],
    });
  });

  it("matches by Arabic name, suggests similar names, and lists the rest for review", () => {
    expect(item("201001").match).toMatchObject({ how: "name" });
    expect(item("201002").match).toMatchObject({ how: "suggested" });
    expect(item("210001").match).toMatchObject({ how: "suggested" });
    // The rice side is matched among the mixed grill's own options.
    expect(item("3331001")).toMatchObject({ role: "option", match: { how: "name", optionId: expect.any(String) } });
    expect(item("999001").match).toBeNull();
    expect(job.preview.items.some((i) => i.code === "201099")).toBe(false);
    expect(item("201001").prices).toEqual({ dine_in: { [seed.branchA.id]: 8000, [seed.branchB.id]: 8000 }, talabat: { [seed.branchA.id]: 9000 }, breadfast: { [seed.branchB.id]: 8800 } });
    // Lentil soup has no options yet, so the POS's bread choice is offered as a new group.
    expect(job.preview.newGroups).toEqual([expect.objectContaining({ itemCode: "201003", kind: "choice", nameAr: "الخبز", minChoices: 1, maxChoices: 1, options: [{ code: "3332001", nameAr: "عيش بلدي" }, { code: "3332002", nameAr: "عيش شامي" }] })]);
  });

  it("re-matches after a person reassigns a price list", async () => {
    const remapped = await owner<typeof job>("PUT", `/imports/${job.id}/pos-lists`, { lists: [{ listId: "4", branchId: null, channel: "breadfast" }] });
    expect(remapped.preview.items.find((i) => i.code === "201001")!.prices.breadfast).toBeUndefined();
    job = await owner<typeof job>("PUT", `/imports/${job.id}/pos-lists`, { lists: [{ listId: "4", branchId: seed.branchB.id, channel: "breadfast" }] });
    expect(item("201001").prices.breadfast).toEqual({ [seed.branchB.id]: 8800 });
  });

  it("applies the POS prices: master, branch overrides, delivery channels, links and new choices", async () => {
    const before = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog`);
    const lamb = dish(before, "ريش ضاني");
    // Decline the suggested orzo soup match; link the unknown item to lamb chops by hand.
    // A grill with sautéed vegetables sold as its own POS item is the mixed grill's vegetables choice.
    const grillBefore = dish(before, "ميكس جريل");
    const veg = grillBefore.optionGroups.flatMap((g) => g.options).find((o) => o.name.ar === "خضار سوتيه")!;
    expect(item("210002").match?.optionId).toBeUndefined();
    const r = await owner<{ linked: number; priceChanges: unknown[]; branchPrices: number; channelPrices: number; groupsAdded: number }>("POST", `/imports/${job.id}/accept`, {
      links: { "201002": null, "999001": { productId: lamb.id }, "210002": { productId: grillBefore.id, optionId: veg.id } },
    });
    expect(r.groupsAdded).toBe(1);

    const after = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog`);
    expect(dish(after, "شوربة خضار").price).toBe(8000);
    expect(dish(after, "شوربة لسان العصفور").price).toBe(8000 /* untouched: the test sheet's 80 */);
    expect(dish(after, "ريش ضاني").price).toBe(5000);
    const grill = dish(after, "ميكس جريل");
    expect(grill.price).toBe(61000);
    const lentil = dish(after, "شوربة عدس");
    expect(lentil.price).toBe(12000);
    const bread = lentil.optionGroups.find((g) => g.name.ar === "الخبز")!;
    expect(bread.options.map((o) => [o.name.ar, o.price])).toEqual([["عيش بلدي", 0], ["عيش شامي", 500]]);

    // Fries cost 10 at branch B only: an option price override there.
    const branchB = await owner<{ id: string; priceOverride: number | null; optionPriceOverrides: Record<string, number> }[]>("GET", `/branches/${seed.branchB.id}/products`);
    const fries = grill.optionGroups.flatMap((g) => g.options).find((o) => /بطاطس/.test(o.name.ar))!;
    expect(branchB.find((p) => p.id === grill.id)!.optionPriceOverrides[fries.id]).toBe(1000);
    // Only what the vegetables add to the grill (650 - 610 at A, 660 - 610 at B) is the option's price.
    expect(grill.optionGroups.flatMap((g) => g.options).find((o) => o.id === veg.id)!.price).toBe(4000);
    expect(branchB.find((p) => p.id === grill.id)!.optionPriceOverrides[veg.id]).toBe(5000);
  });

  it("keeps the links, so the next import matches by POS code", async () => {
    job = await upload();
    expect(item("201001").match).toMatchObject({ how: "pos_ref" });
    expect(item("999001").match).toMatchObject({ how: "pos_ref" });
    expect(item("201002").match).toMatchObject({ how: "suggested" });
    await owner("POST", `/imports/${job.id}/accept`, { links: { "201002": null } });
  });

  it("exports the platform's prices into the same Deyafa file", async () => {
    const catalog = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog`);
    await owner("PATCH", `/products/${dish(catalog, "شوربة خضار").id}`, { price: 8500 });
    const res = await api.request("/api/pos/deyafa/export", { headers: { authorization: `Bearer ${ownerToken}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/vnd.ms-excel");
    const out = new Uint8Array(await res.arrayBuffer());
    expect(out.length).toBe(deyafa.length);
    const prices = readDeyafaMenu(out).prices;
    const price = (list: string, code: string) => prices.find((p) => p.listId === list && p.itemCode === code)?.price;
    expect(price("1", "201001")).toBe(85);
    // The grill-with-vegetables item is written back as grill plus vegetables.
    expect(price("1", "210002")).toBe(650);
    expect(price("2", "210002")).toBe(660);
    expect(price("2", "201001")).toBe(85);
    // Delivery prices come from the stored channel prices; another brand's list stays as it was.
    expect(price("3", "201001")).toBe(90);
    expect(price("5", "201001")).toBe(1);
    // Items nobody linked keep the POS's price.
    expect(price("1", "201002")).toBe(95);
  });

  it("says how many prices it wrote, or why it wrote none", async () => {
    const get = (q: string) => api.request(`/api/pos/deyafa/export${q}`, { headers: { authorization: `Bearer ${ownerToken}` } });
    const ok = await get(`?brandId=${seed.brandId}`);
    expect(Number(ok.headers.get("x-prices-changed"))).toBeGreaterThan(0);
    expect(ok.headers.get("x-export-reason")).toBeNull();
    // A brand whose import was never accepted has no dish linked to the file.
    const empty = await owner<{ id: string }>("POST", "/brands", { slug: "never-imported", nameEn: "Never imported", nameAr: "لم يستورد" });
    const none = await get(`?brandId=${empty.id}`);
    expect(none.headers.get("x-prices-changed")).toBe("0");
    expect(none.headers.get("x-export-reason")).toBe("no_links");
  });

  it("refuses an export before any POS file was imported", async () => {
    const res = await api.request("/api/pos/foodics/export", { headers: { authorization: `Bearer ${ownerToken}` } });
    expect(res.status).toBe(404);
    expect(await res.text()).toMatch(/Import a Foodics file first/);
  });
});
