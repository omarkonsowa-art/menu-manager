import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Delivery prices (Talabat, Breadfast) per branch: listed with the dine-in price, edited, never shown to guests. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let owner: ApiCall;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
type Rows = { channels: string[]; rows: { productId: string; optionId: string; nameAr: string; dineIn: number | null; prices: Record<string, number> }[] };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  seed = await seedSeekhMashwy(owner, xlsx);
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("delivery prices", () => {
  it("lists every dish on the branch's menu with its dine-in price and the default channels", async () => {
    const r = await owner<Rows>("GET", `/branches/${seed.branchA.id}/channel-prices`);
    expect(r.channels).toEqual(["talabat", "breadfast"]);
    const soup = r.rows.find((x) => x.nameAr === "شوربة خضار")!;
    expect(soup).toMatchObject({ optionId: "", dineIn: 7000, prices: {} });
  });

  it("saves and clears a branch's channel prices without touching other branches or the guest price", async () => {
    const before = await owner<Rows>("GET", `/branches/${seed.branchA.id}/channel-prices`);
    const soup = before.rows.find((x) => x.nameAr === "شوربة خضار")!;
    await owner("PUT", `/branches/${seed.branchA.id}/channel-prices`, { changes: [{ productId: soup.productId, channel: "talabat", price: 8400 }, { productId: soup.productId, channel: "careem", price: 9000 }] });
    let a = await owner<Rows>("GET", `/branches/${seed.branchA.id}/channel-prices`);
    expect(a.channels).toEqual(["talabat", "breadfast", "careem"]);
    expect(a.rows.find((x) => x.productId === soup.productId && !x.optionId)).toMatchObject({ dineIn: 7000, prices: { talabat: 8400, careem: 9000 } });
    const b = await owner<Rows>("GET", `/branches/${seed.branchB.id}/channel-prices`);
    expect(b.rows.find((x) => x.productId === soup.productId)!.prices).toEqual({});

    await owner("PUT", `/branches/${seed.branchA.id}/channel-prices`, { changes: [{ productId: soup.productId, channel: "careem", price: null }] });
    a = await owner<Rows>("GET", `/branches/${seed.branchA.id}/channel-prices`);
    expect(a.rows.find((x) => x.productId === soup.productId && !x.optionId)!.prices).toEqual({ talabat: 8400 });
  });

  it("refuses dine-in, bad prices and dishes from another brand", async () => {
    const r = await owner<Rows>("GET", `/branches/${seed.branchA.id}/channel-prices`);
    const id = r.rows[0]!.productId;
    const put = (changes: unknown[]) => owner("PUT", `/branches/${seed.branchA.id}/channel-prices`, { changes }).then(() => 200, (e: { status: number }) => e.status);
    expect(await put([{ productId: id, channel: "dine_in", price: 100 }])).toBe(400);
    expect(await put([{ productId: id, channel: "talabat", price: -1 }])).toBe(400);
    expect(await put([{ productId: id, channel: "talabat", price: 10.5 }])).toBe(400);
    expect(await put([{ productId: "prd_nope", channel: "talabat", price: 100 }])).toBe(404);
  });
});
