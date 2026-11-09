import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { readDeyafaMenu } from "@menu/importer";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import type { UnmatchedPrice } from "../apps/api/src/pos";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Prices saved on the Delivery prices page and branch prices reach the Deyafa export, per channel and
 * per branch (audit P1 #2), and any saved price the file has no cell for is named with the reason.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const deyafa = readFileSync(fileURLToPath(new URL("./deyafa-pos-test.xls", import.meta.url)));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let token: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

type Rows = { channels: string[]; rows: { productId: string; optionId: string; posRef: string | null; prices: Record<string, number> }[] };
const rowOf = async (branchId: string, posRef: string) => (await owner<Rows>("GET", `/branches/${branchId}/channel-prices`)).rows.find((r) => r.posRef === posRef)!;
const setChannel = (branchId: string, changes: { productId: string; optionId?: string; channel: string; price: number | null }[]) => owner("PUT", `/branches/${branchId}/channel-prices`, { changes });

const exported = async () => {
  const res = await api.request(`/api/pos/deyafa/export?brandId=${seed.brandId}`, { headers: { authorization: `Bearer ${token}` } });
  expect(res.status).toBe(200);
  const prices = readDeyafaMenu(new Uint8Array(await res.arrayBuffer())).prices;
  return { price: (list: string, code: string) => prices.find((p) => p.listId === list && p.itemCode === code)?.price, unmatched: Number(res.headers.get("x-prices-unmatched")) };
};
const check = () => owner<{ changed: number; unmatched: UnmatchedPrice[] }>("GET", `/pos/deyafa/export/check?brandId=${seed.brandId}`);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  token = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const form = new FormData();
  form.set("file", new File([deyafa], "اخر الاسعار.xls"));
  const job = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/imports`, form);
  await owner("POST", `/imports/${job.id}/accept`, { links: { "201002": null } });
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("delivery and branch prices in the Deyafa export", () => {
  it("starts with nothing to write and nothing unmatched", async () => {
    const c = await check();
    expect(c.unmatched).toEqual([]);
  });

  it("writes a saved Talabat price for branch A and a Breadfast price for branch B", async () => {
    const soupA = await rowOf(seed.branchA.id, "201001");
    expect(soupA.prices.talabat).toBe(9000);
    await setChannel(seed.branchA.id, [{ productId: soupA.productId, channel: "talabat", price: 9300 }]);
    const soupB = await rowOf(seed.branchB.id, "201001");
    await setChannel(seed.branchB.id, [{ productId: soupB.productId, channel: "breadfast", price: 8150 }]);
    const x = await exported();
    expect(x.price("3", "201001")).toBe(93);
    expect(x.price("4", "201001")).toBe(81.5);
    // Nothing else moved: the other channel and the dine-in lists keep their prices.
    expect(x.price("1", "201001")).toBe(80);
    expect(x.price("2", "201001")).toBe(80);
    expect(x.unmatched).toBe(0);
  });

  it("writes a saved delivery price for an option the POS sells as its own item", async () => {
    const rice = await rowOf(seed.branchA.id, "3331001");
    expect(rice.optionId).not.toBe("");
    await setChannel(seed.branchA.id, [{ productId: rice.productId, optionId: rice.optionId, channel: "talabat", price: 1500 }]);
    expect((await exported()).price("3", "3331001")).toBe(15);
  });

  it("writes a branch price into that branch's dine-in list only", async () => {
    const soup = await rowOf(seed.branchB.id, "201001");
    await owner("PUT", `/branches/${seed.branchB.id}/products/${soup.productId}`, { priceOverride: 8700 });
    const x = await exported();
    expect(x.price("2", "201001")).toBe(87);
    expect(x.price("1", "201001")).toBe(80);
  });

  it("names a saved price with no list for its branch and channel instead of dropping it silently", async () => {
    // The file has no Breadfast list for branch A.
    const soup = await rowOf(seed.branchA.id, "201001");
    await setChannel(seed.branchA.id, [{ productId: soup.productId, channel: "breadfast", price: 8800 }]);
    const c = await check();
    expect(c.unmatched).toMatchObject([{ branchId: seed.branchA.id, channel: "breadfast", productId: soup.productId, reason: "no_list", price: 8800, branch: { en: "Test Branch A" } }]);
    expect((await exported()).unmatched).toBe(1);
    await setChannel(seed.branchA.id, [{ productId: soup.productId, channel: "breadfast", price: null }]);
  });

  it("names a saved price for a dish the POS has no code for", async () => {
    const uncoded = (await owner<Rows>("GET", `/branches/${seed.branchA.id}/channel-prices`)).rows.find((r) => !r.posRef && !r.optionId)!;
    await setChannel(seed.branchA.id, [{ productId: uncoded.productId, channel: "talabat", price: 12300 }]);
    const c = await check();
    expect(c.unmatched.map((u) => [u.productId, u.reason])).toEqual([[uncoded.productId, "no_code"]]);
    await setChannel(seed.branchA.id, [{ productId: uncoded.productId, channel: "talabat", price: null }]);
  });

  it("uses the branch of the same place's dine-in list when a delivery list was never matched", async () => {
    const { posPriceLists } = schema;
    // As on staging: lists matched by hand before delivery codes followed their branch.
    await dbHandle.db.update(posPriceLists).set({ branchId: null }).where(and(eq(posPriceLists.pos, "deyafa"), eq(posPriceLists.listId, "3")));
    const soup = await rowOf(seed.branchA.id, "201001");
    await setChannel(seed.branchA.id, [{ productId: soup.productId, channel: "talabat", price: 9400 }]);
    const x = await exported();
    expect(x.price("3", "201001")).toBe(94);
    expect(x.unmatched).toBe(0);
  });
});
