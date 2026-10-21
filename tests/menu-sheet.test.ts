import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { readMenuWorkbook, writeMenuWorkbook, buildPreview } from "@menu/importer";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** The blank import template and the catalog written in the same layout, so a download can be edited and imported back. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let ownerToken: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

const download = async (path: string, token?: string) => api.request(`/api${path}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  ownerToken = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("menu sheet", () => {
  it("writes rows the import reads back unchanged", async () => {
    const rows = [
      { categoryEn: "Grills", categoryAr: "مشويات", nameEn: "Kofta", nameAr: "كفتة", descriptionEn: "Charcoal grilled", descriptionAr: "على الفحم", price: 85.5, additions: [{ en: "1/4 kg", ar: "ربع كيلو", price: 120 }, { en: "Extra bread", ar: "عيش زيادة", price: 5 }] },
      { categoryEn: "Soups", categoryAr: "شوربة", nameEn: "Lentil soup", nameAr: "شوربة عدس", descriptionEn: "", descriptionAr: "", price: null, additions: [] },
    ];
    const back = await readMenuWorkbook(await writeMenuWorkbook(rows));
    expect(back.map(({ rowNumber: _, ...r }) => r)).toEqual(rows);
  });

  it("offers a blank template that reads as an empty menu", async () => {
    expect((await download("/import-template")).status).toBe(401);
    const res = await download("/import-template", ownerToken);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("spreadsheetml");
    expect(await readMenuWorkbook(new Uint8Array(await res.arrayBuffer()))).toEqual([]);
  });

  it("exports the catalog in the import layout, every dish with its price and options", async () => {
    const catalog = await owner<{ products: { name: { en: string; ar: string }; description: { en: string; ar: string }; price: number | null; optionGroups: { options: unknown[] }[] }[] }>("GET", `/brands/${seed.brandId}/catalog`);
    const res = await download(`/brands/${seed.brandId}/menu-sheet`, ownerToken);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toContain(".xlsx");
    const rows = await readMenuWorkbook(new Uint8Array(await res.arrayBuffer()));
    const preview = buildPreview(rows);
    expect(preview.products.length).toBe(catalog.products.length);
    for (const p of catalog.products) {
      // The sample menu has dishes sharing an English name, so match on both names and the description.
      const back = preview.products.find((x) => x.name.en === p.name.en && x.name.ar === p.name.ar && x.description.ar === p.description.ar)!;
      expect(back.price).toBe(p.price);
      expect(back.optionGroups.flatMap((g) => g.options).length).toBe(p.optionGroups.flatMap((g) => g.options).length);
    }
  });
});
