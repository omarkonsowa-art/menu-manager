import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { readDeyafaMenu } from "@menu/importer";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import type { UnmatchedPrice } from "../apps/api/src/pos";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * The Deyafa export as a round trip (audit retest P1 #2): each test compares the WHOLE price table of
 * the exported workbook (every list, every item row) with the file that was imported, so a change
 * shows up in exactly the rows meant and nowhere else. Covers both branches, dine-in and both
 * delivery channels, an option sold as its own item, blank cells, codes linked to no dish, another
 * brand's list in the same file, putting a cleared price back, and importing the export again.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const deyafa = new Uint8Array(readFileSync(fileURLToPath(new URL("./deyafa-pos-test.xls", import.meta.url))));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let token: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

type Rows = { rows: { productId: string; optionId: string; posRef: string | null; prices: Record<string, number> }[] };
const rowOf = async (branchId: string, posRef: string) => (await owner<Rows>("GET", `/branches/${branchId}/channel-prices`)).rows.find((r) => r.posRef === posRef)!;
const setChannel = (branchId: string, changes: { productId: string; optionId?: string; channel: string; price: number | null }[]) => owner("PUT", `/branches/${branchId}/channel-prices`, { changes });

/** Every price row of a Deyafa workbook as "list/item" → price, in file order. */
const table = (file: Uint8Array) => new Map(readDeyafaMenu(file).prices.map((p) => [`${p.listId}/${p.itemCode}`, p.price]));
const original = table(deyafa);

const exportFile = async () => {
  const res = await api.request(`/api/pos/deyafa/export?brandId=${seed.brandId}`, { headers: { authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  return new Uint8Array(await res.arrayBuffer());
};
/** The rows whose price differs from the imported file, and any rows added or lost. */
const diff = (file: Uint8Array) => {
  const now = table(file);
  const changed = Object.fromEntries([...now].filter(([k, v]) => original.get(k) !== v));
  return { changed, added: [...now.keys()].filter((k) => !original.has(k)), lost: [...original.keys()].filter((k) => !now.has(k)), order: [...now.keys()].join() === [...original.keys()].join() };
};
const check = () => owner<{ unmatched: UnmatchedPrice[] }>("GET", `/pos/deyafa/export/check?brandId=${seed.brandId}`);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  token = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const form = new FormData();
  form.set("file", new File([deyafa as Uint8Array<ArrayBuffer>], "اخر الاسعار.xls"));
  const job = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/imports`, form);
  // 201002 stays linked to no dish (the suggested match is declined).
  await owner("POST", `/imports/${job.id}/accept`, { links: { "201002": null } });
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("Deyafa export round trip", () => {
  it("writes back an untouched import exactly: same rows, same order, same prices, same size", async () => {
    const out = await exportFile();
    expect(out.length).toBe(deyafa.length);
    expect(diff(out)).toEqual({ changed: {}, added: [], lost: [], order: true });
    // The other sheets come back as they were too.
    const [a, b] = [readDeyafaMenu(deyafa), readDeyafaMenu(out)];
    expect(b.items).toEqual(a.items);
    expect(b.categories).toEqual(a.categories);
    expect(b.priceLists).toEqual(a.priceLists);
  });

  it("changes exactly the cells edited across both branches, dine-in and both channels", async () => {
    const soupA = await rowOf(seed.branchA.id, "201001");
    const soupB = await rowOf(seed.branchB.id, "201001");
    const grillA = await rowOf(seed.branchA.id, "210001");
    const riceA = await rowOf(seed.branchA.id, "3331001");
    await setChannel(seed.branchA.id, [
      { productId: soupA.productId, channel: "talabat", price: 9250 },
      { productId: grillA.productId, channel: "talabat", price: 71500 },
      { productId: riceA.productId, optionId: riceA.optionId, channel: "talabat", price: 1200 },
    ]);
    await setChannel(seed.branchB.id, [{ productId: soupB.productId, channel: "breadfast", price: 8975 }]);
    await owner("PUT", `/branches/${seed.branchB.id}/products/${grillA.productId}`, { priceOverride: 62500 });
    const d = diff(await exportFile());
    expect(d).toEqual({
      changed: { "3/201001": 92.5, "3/210001": 715, "3/3331001": 12, "4/201001": 89.75, "2/210001": 625 },
      added: [],
      lost: [],
      order: true,
    });
  });

  it("leaves blank cells blank, codes linked to no dish alone, and another brand's list untouched", async () => {
    const d = diff(await exportFile());
    // 201003 has no Talabat cell: none is invented. 201002 (linked to nothing) and list 5 (Latino) keep theirs.
    expect(Object.keys(d.changed).some((k) => k.endsWith("/201002") || k.startsWith("5/"))).toBe(false);
    expect(d.added).toEqual([]);
    // A Talabat price saved for 201003 has no cell to go in: it's named, not written.
    const lentil = await rowOf(seed.branchA.id, "201003");
    await setChannel(seed.branchA.id, [{ productId: lentil.productId, channel: "talabat", price: 13000 }]);
    const c = await check();
    expect(c.unmatched).toMatchObject([{ productId: lentil.productId, channel: "talabat", reason: "not_in_list", price: 13000 }]);
    expect(diff(await exportFile()).added).toEqual([]);
    await setChannel(seed.branchA.id, [{ productId: lentil.productId, channel: "talabat", price: null }]);
    expect((await check()).unmatched).toEqual([]);
  });

  it("puts the file's own price back when a saved delivery price is cleared", async () => {
    const soupA = await rowOf(seed.branchA.id, "201001");
    await setChannel(seed.branchA.id, [{ productId: soupA.productId, channel: "talabat", price: null }]);
    const d = diff(await exportFile());
    expect(d.changed["3/201001"]).toBeUndefined();
    expect(table(await exportFile()).get("3/201001")).toBe(original.get("3/201001"));
  });

  it("imports its own export without moving any price, and exports the same file again", async () => {
    const prices = async () => [...(await owner<Rows>("GET", `/branches/${seed.branchA.id}/channel-prices`)).rows, ...(await owner<Rows>("GET", `/branches/${seed.branchB.id}/channel-prices`)).rows];
    const before = await prices();
    const catalog = await owner<unknown>("GET", `/brands/${seed.brandId}/catalog`);
    const first = await exportFile();
    const form = new FormData();
    form.set("file", new File([first as Uint8Array<ArrayBuffer>], "export.xls"));
    const job = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/imports`, form);
    const r = await owner<{ priceChanges: unknown[] }>("POST", `/imports/${job.id}/accept`, { links: { "201002": null } });
    expect(r.priceChanges).toEqual([]);
    expect(await owner<unknown>("GET", `/brands/${seed.brandId}/catalog`)).toEqual(catalog);
    // Every delivery price saved before is the same after. The one cleared above is filled from the
    // file again (Deyafa is the source of truth for what the app holds no price of its own for).
    const after = await prices();
    expect(after.length).toBe(before.length);
    for (const [i, row] of before.entries()) {
      for (const [channel, v] of Object.entries(row.prices)) expect(after[i]!.prices[channel]).toBe(v);
      for (const [channel, v] of Object.entries(after[i]!.prices)) if (!(channel in row.prices)) expect([row.posRef, channel, v]).toEqual(["201001", "talabat", original.get("3/201001")! * 100]);
    }
    expect(table(await exportFile())).toEqual(table(first));
  });
});
