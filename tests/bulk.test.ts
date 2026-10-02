import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { applyPriceChange } from "../apps/api/src/routes/bulk";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Bulk editing (PRD section 7): many prices, dishes and branches at once with a dry run, opening a
 * branch set up like another, reusing sections across brands, and publishing a master price change
 * to several branches in one go, under the same approval rules as one branch.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let roleIds: Record<string, string>;
const tokens: Record<string, string> = {};
let owner: ApiCall;
let brandMgr: ApiCall;
let brandMgr2: ApiCall;
type Product = { id: string; price: number | null; optionGroups: { kind: string; options: { id: string; price: number }[] }[] };
let catalog: { products: Product[]; categories: { id: string; name: { en: string }; productIds: string[] }[] };

type Res = { status: number; body: Record<string, any> };
const raw = async (who: string, method: string, path: string, body?: unknown): Promise<Res> => {
  const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

const invite = async (email: string, roleKey: string, scopeType: string, scopeId: string) => {
  await owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[roleKey], scopeType, scopeId }] });
  tokens[email] = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  return client(api, tokens[email]!);
};

const live = (branchId: string) => store.liveSnapshot(branchId)!;
const products = () => owner<Product[]>("GET", `/brands/${seed.brandId}/catalog`).then((c) => (c as unknown as typeof catalog).products);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  tokens.owner = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  brandMgr = await invite("brand@local.test", "brand_manager", "brand", seed.brandId);
  brandMgr2 = await invite("brand2@local.test", "brand_manager", "brand", seed.brandId);
  await invite("branch@local.test", "branch_manager", "branch", seed.branchA.id);
  catalog = await owner("GET", `/brands/${seed.brandId}/catalog`);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("price changes", () => {
  it("round as asked and never go below zero", () => {
    expect(applyPriceChange(12000, { percent: 10 })).toBe(13200);
    expect(applyPriceChange(12300, { percent: 10, round: 500 })).toBe(13500);
    expect(applyPriceChange(12000, { amount: -2500 })).toBe(9500);
    expect(applyPriceChange(1000, { amount: -2500 })).toBeNull();
    expect(applyPriceChange(1000, { set: 4500 })).toBe(4500);
  });
});

describe("master prices in bulk", () => {
  let section: (typeof catalog.categories)[number];
  let sized: Product;

  it("show what would change before changing anything", async () => {
    sized = catalog.products.find((p) => p.optionGroups.some((g) => g.kind === "size"))!;
    section = catalog.categories.find((c) => c.productIds.includes(sized.id))!;
    const dry = await brandMgr<{ applied: boolean; changes: { productId: string; after: number | null; sizes: { before: number; after: number }[] }[] }>("POST", `/brands/${seed.brandId}/bulk/prices`, { categoryIds: [section.id], change: { percent: 10, round: 500 }, dryRun: true });
    expect(dry.applied).toBe(false);
    expect(dry.changes.length).toBeGreaterThan(0);
    const size = dry.changes.find((x) => x.productId === sized.id)!.sizes[0]!;
    expect(size.after).toBe(Math.round((size.before * 1.1) / 500) * 500);
    expect(await products()).toEqual(catalog.products);
  });

  it("are refused for people without price.edit, and when a price would go below zero", async () => {
    expect((await raw("branch@local.test", "POST", `/brands/${seed.brandId}/bulk/prices`, { categoryIds: [section.id], change: { percent: 10 } })).status).toBe(403);
    expect((await raw("brand@local.test", "POST", `/brands/${seed.brandId}/bulk/prices`, { categoryIds: [section.id], change: { amount: -100000000 } })).status).toBe(400);
    expect((await raw("brand@local.test", "POST", `/brands/${seed.brandId}/bulk/prices`, { categoryIds: [section.id], change: { percent: 10, amount: 5 } })).status).toBe(400);
    expect((await raw("brand@local.test", "POST", `/brands/${seed.brandId}/bulk/prices`, { productIds: ["prd_missing"], change: { percent: 10 } })).status).toBe(404);
  });

  it("change base and size prices together", async () => {
    const done = await brandMgr<{ applied: boolean; changes: { productId: string; after: number | null }[] }>("POST", `/brands/${seed.brandId}/bulk/prices`, { categoryIds: [section.id], change: { percent: 10, round: 500 } });
    expect(done.applied).toBe(true);
    const now = await products();
    const before = sized.optionGroups.find((g) => g.kind === "size")!.options[0]!.price;
    expect(now.find((p) => p.id === sized.id)!.optionGroups.find((g) => g.kind === "size")!.options[0]!.price).toBe(Math.round((before * 1.1) / 500) * 500);
  });
});

describe("publishing several branches", () => {
  it("publishes none when any branch still needs approval", async () => {
    const before = JSON.stringify(live(seed.branchA.id).products);
    const res = await raw("brand@local.test", "POST", `/brands/${seed.brandId}/publish`, {});
    expect(res.status).toBe(409);
    expect(res.body.blocked.map((b: { branchId: string }) => b.branchId).sort()).toEqual([seed.branchA.id, seed.branchB.id].sort());
    expect(res.body.blocked[0].needsApproval).toEqual(["price.master"]);
    expect(JSON.stringify(live(seed.branchA.id).products)).toBe(before);
  });

  it("asks once per branch, takes approvals in one go, then publishes them all", async () => {
    const asked = await brandMgr<{ results: { branchId: string; request: { id: string } | null }[] }>("POST", `/brands/${seed.brandId}/approval-requests`, { note: "10% up" });
    expect(asked.results.every((r) => r.request)).toBe(true);
    const ids = asked.results.map((r) => r.request!.id);
    const mine = await brandMgr<{ results: { ok: boolean }[] }>("POST", "/approval-requests/decide", { ids, approve: true });
    expect(mine.results.every((r) => !r.ok)).toBe(true);
    const decided = await brandMgr2<{ results: { id: string; ok: boolean; status: string }[] }>("POST", "/approval-requests/decide", { ids, approve: true });
    expect(decided.results.map((r) => r.status)).toEqual(["approved", "approved"]);
    const published = await brandMgr<{ results: { branchId: string; approvalRequestId: string }[] }>("POST", `/brands/${seed.brandId}/publish`, {});
    expect(published.results.map((r) => r.approvalRequestId).sort()).toEqual([...ids].sort());
    const now = await products();
    for (const b of [seed.branchA.id, seed.branchB.id]) {
      for (const p of now.filter((x) => x.price != null && !x.optionGroups.some((g) => g.kind === "size"))) expect(live(b).products[p.id]?.displayPrice).toBe(p.price);
    }
  });

  it("can be limited to chosen branches", async () => {
    expect((await raw("owner", "POST", `/brands/${seed.brandId}/publish`, { branchIds: ["brn_missing"] })).status).toBe(404);
    const r = await owner<{ results: { branchId: string; unchanged: boolean }[] }>("POST", `/brands/${seed.brandId}/publish`, { branchIds: [seed.branchA.id] });
    expect(r.results).toEqual([expect.objectContaining({ branchId: seed.branchA.id, unchanged: true })]);
  });
});

describe("dishes on many branches", () => {
  it("checks every branch before changing any", async () => {
    const section = catalog.categories[0]!;
    const res = await raw("branch@local.test", "POST", `/brands/${seed.brandId}/bulk/branch-products`, { branchIds: [seed.branchA.id, seed.branchB.id], categoryIds: [section.id], priceOverride: { amount: 1000 } });
    expect(res.status).toBe(403);
    const draft = await owner<{ id: string; priceOverride: number | null }[]>("GET", `/branches/${seed.branchA.id}/products`);
    expect(draft.every((p) => p.priceOverride == null)).toBe(true);
  });

  it("marks a whole section sold out everywhere at once", async () => {
    const section = catalog.categories[0]!;
    const r = await owner<{ branches: { branchId: string; changes: number; publishedAvailability: string | null }[] }>("POST", `/brands/${seed.brandId}/bulk/branch-products`, { branchIds: [seed.branchA.id, seed.branchB.id], categoryIds: [section.id], availability: "sold_out" });
    expect(r.branches.every((b) => b.changes === section.productIds.length && b.publishedAvailability)).toBe(true);
    for (const b of [seed.branchA.id, seed.branchB.id]) for (const id of section.productIds) expect(live(b).products[id]!.availability).toBe("sold_out");
  });

  it("moves branch prices from each branch's current price, and clears them", async () => {
    const section = catalog.categories[1]!;
    const dry = await owner<{ changes: { branchId: string; after: { price: number | null } }[] }>("POST", `/brands/${seed.brandId}/bulk/branch-products`, { branchIds: [seed.branchA.id], categoryIds: [section.id], priceOverride: { amount: 1000 }, dryRun: true });
    expect(dry.changes.length).toBe(section.productIds.length);
    await owner("POST", `/brands/${seed.brandId}/bulk/branch-products`, { branchIds: [seed.branchA.id], categoryIds: [section.id], priceOverride: { amount: 1000 } });
    const now = await products();
    const draft = await owner<{ id: string; priceOverride: number | null }[]>("GET", `/branches/${seed.branchA.id}/products`);
    const first = now.find((p) => p.id === section.productIds[0])!;
    if (first.price != null) expect(draft.find((p) => p.id === first.id)!.priceOverride).toBe(first.price + 1000);
    await owner("POST", `/brands/${seed.brandId}/bulk/branch-products`, { branchIds: [seed.branchA.id], categoryIds: [section.id], priceOverride: null });
    const cleared = await owner<{ id: string; priceOverride: number | null }[]>("GET", `/branches/${seed.branchA.id}/products`);
    expect(cleared.every((p) => p.priceOverride == null)).toBe(true);
  });
});

describe("branch setup", () => {
  it("opens a new branch set up like another one", async () => {
    await owner("PUT", `/branches/${seed.branchA.id}/products/${catalog.products[0]!.id}`, { priceOverride: 12345 });
    await owner("PUT", `/branches/${seed.branchA.id}/products/${catalog.products[1]!.id}`, { active: false });
    const made = await owner<{ id: string; qrToken: string; dishes: number; branchPrices: number }>("POST", `/brands/${seed.brandId}/branches/clone`, { slug: "test-c", nameEn: "Test Branch C", nameAr: "الفرع التجريبي ج", copyFrom: seed.branchA.id });
    expect(made.qrToken).toBeTruthy();
    expect(made.dishes).toBe(catalog.products.length - 1);
    expect(made.branchPrices).toBe(1);
    const draft = await owner<{ id: string; active: boolean; priceOverride: number | null }[]>("GET", `/branches/${made.id}/products`);
    expect(draft.find((p) => p.id === catalog.products[0]!.id)!.priceOverride).toBe(12345);
    expect(draft.find((p) => p.id === catalog.products[1]!.id)!.active).toBe(false);
    expect((await raw("owner", "POST", `/brands/${seed.brandId}/branches/clone`, { slug: "test-c", nameEn: "x", nameAr: "x", copyFrom: seed.branchA.id })).status).toBe(409);
    expect((await raw("branch@local.test", "POST", `/brands/${seed.brandId}/branches/clone`, { slug: "test-d", nameEn: "x", nameAr: "x", copyFrom: seed.branchA.id })).status).toBe(403);
  });

  it("copies one branch's setup onto another, with or without prices", async () => {
    const r = await owner<{ dishes: number; branchPrices: number }>("POST", `/branches/${seed.branchB.id}/copy-setup`, { fromBranchId: seed.branchA.id, prices: false });
    expect(r.branchPrices).toBe(0);
    const draft = await owner<{ id: string; active: boolean; priceOverride: number | null }[]>("GET", `/branches/${seed.branchB.id}/products`);
    expect(draft.find((p) => p.id === catalog.products[1]!.id)!.active).toBe(false);
    expect(draft.find((p) => p.id === catalog.products[0]!.id)!.priceOverride).toBeNull();
    expect((await raw("branch@local.test", "POST", `/branches/${seed.branchA.id}/copy-setup`, { fromBranchId: seed.branchB.id })).status).toBe(403);
  });
});

describe("sections from another brand", () => {
  it("are copied with their dishes, and copying again reuses those dishes", async () => {
    const other = await owner<{ id: string }>("POST", "/brands", { slug: "mabroom-test", nameEn: "Mabroom", nameAr: "مبروم" });
    const section = catalog.categories[0]!;
    const first = await owner<{ sections: { categoryId: string; dishes: number; newDishes: number }[] }>("POST", `/brands/${other.id}/categories/copy`, { fromBrandId: seed.brandId, categoryIds: [section.id] });
    expect(first.sections[0]).toMatchObject({ dishes: section.productIds.length, newDishes: section.productIds.length });
    const again = await owner<{ sections: { newDishes: number }[] }>("POST", `/brands/${other.id}/categories/copy`, { fromBrandId: seed.brandId, categoryIds: [section.id] });
    expect(again.sections[0]!.newDishes).toBe(0);
    const copied = await owner<{ products: Product[]; categories: { name: { en: string }; productIds: string[] }[] }>("GET", `/brands/${other.id}/catalog`);
    expect(copied.products).toHaveLength(section.productIds.length);
    expect(copied.categories.map((c) => c.name.en)).toEqual([section.name.en, section.name.en]);
    expect((await raw("brand@local.test", "POST", `/brands/${other.id}/categories/copy`, { fromBrandId: seed.brandId, categoryIds: [section.id] })).status).toBe(403);
  });
});
