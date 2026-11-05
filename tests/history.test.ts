import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { schema } from "@menu/db";
import { asc, eq } from "drizzle-orm";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Version history and going back (PRD section 10): every publish is a version, a branch can go
 * back to one through the usual approval rules, and a brand can put its master catalog back to a
 * published version, which then reaches each branch through its next (approved) publish.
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
let dishes: { id: string; price: number }[];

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

type Version = { id: string; kind: string; restoredFrom: string | null; live: boolean; canRestore: boolean; changes: { category: string; text: string }[] };
const history = (branchId: string) => owner<Version[]>("GET", `/branches/${branchId}/history`);
const livePrice = (branchId: string, productId: string) => store.liveSnapshot(branchId)!.products[productId]?.displayPrice;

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
  const all = await owner<{ id: string; price: number | null; optionGroups: { kind: string }[] }[]>("GET", `/branches/${seed.branchA.id}/products`);
  dishes = all.filter((p) => p.price != null && !p.optionGroups.some((g) => g.kind === "size")) as typeof dishes;
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("branch history", () => {
  let first: string;

  it("lists every version with what it changed", async () => {
    const [v] = await history(seed.branchA.id);
    expect(await history(seed.branchA.id)).toHaveLength(1);
    expect(v).toMatchObject({ kind: "full", live: true, canRestore: false });
    expect(v!.changes.some((c) => c.text.includes("added to the menu"))).toBe(true);
    first = v!.id;

    await brandMgr("PATCH", `/products/${dishes[0]!.id}`, { price: dishes[0]!.price + 5000 });
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    const [latest, older] = await history(seed.branchA.id);
    expect(latest!.live).toBe(true);
    expect(older).toMatchObject({ id: first, live: false, canRestore: true });
    expect(latest!.changes).toEqual([expect.objectContaining({ category: "price.master" })]);

    const one = await owner<{ snapshot: { publicationId: string } }>("GET", `/branches/${seed.branchA.id}/history/${first}`);
    expect(one.snapshot.publicationId).toBe(first);
  });

  it("goes back only with a second person's approval when prices change", async () => {
    // Sold out now; going back must not bring yesterday's availability with it.
    await owner("PUT", `/branches/${seed.branchA.id}/products/${dishes[1]!.id}`, { availability: "sold_out" });

    const plan = await owner<{ needsApproval: string[]; changes: { text: string }[] }>("GET", `/branches/${seed.branchA.id}/rollback/${first}`);
    expect(plan.needsApproval).toEqual(["price.master"]);
    // The dialog knows before "Go back now" whether this person needs someone else.
    expect(plan).toMatchObject({ selfApproves: true });
    expect((await brandMgr<{ selfApproves: boolean }>("GET", `/branches/${seed.branchA.id}/rollback/${first}`)).selfApproves).toBe(false);
    expect((await raw("branch@local.test", "POST", `/branches/${seed.branchA.id}/rollback`, { publicationId: first })).status).toBe(403);
    const blocked = await raw("brand@local.test", "POST", `/branches/${seed.branchA.id}/rollback`, { publicationId: first });
    expect(blocked.status).toBe(409);
    expect(blocked.body.needsApproval).toEqual(["price.master"]);

    const sent = mailer.sent.length;
    const request = await brandMgr<{ id: string; kind: string; changes: { text: string }[]; notified: number }>("POST", `/branches/${seed.branchA.id}/rollback-requests`, { publicationId: first, note: "Wrong price went out" });
    expect(request.kind).toBe("rollback");
    expect(request.changes[0]!.text).toMatch(/^Go back to the menu published /);
    expect(request.notified).toBeGreaterThan(0);
    expect(mailer.sent.length).toBe(sent + request.notified);
    expect((await raw("brand@local.test", "POST", `/approval-requests/${request.id}/approve`)).status).toBe(403);
    await brandMgr2("POST", `/approval-requests/${request.id}/approve`);

    const done = await brandMgr<{ publicationId: string; approvalRequestId: string }>("POST", `/branches/${seed.branchA.id}/rollback`, { publicationId: first });
    expect(done.approvalRequestId).toBe(request.id);
    expect(livePrice(seed.branchA.id, dishes[0]!.id)).toBe(dishes[0]!.price);
    expect(store.liveSnapshot(seed.branchA.id)!.products[dishes[1]!.id]!.availability).toBe("sold_out");
    const [latest] = await history(seed.branchA.id);
    expect(latest).toMatchObject({ id: done.publicationId, kind: "rollback", restoredFrom: first, live: true });
    const requests = await owner<{ id: string; status: string }[]>("GET", "/approval-requests?status=all");
    expect(requests.find((r) => r.id === request.id)!.status).toBe("published");

    // The master price is still the new one in the draft, so the next publish asks about it again.
    const changes = await owner<{ needsApproval: string[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.needsApproval).toEqual(["price.master"]);
  });

  it("puts the branch's own prices back in the draft too", async () => {
    const dish = dishes[2]!;
    await owner("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: 99900 });
    const pub = await owner<{ publicationId: string }>("POST", `/branches/${seed.branchA.id}/publish`);
    expect(livePrice(seed.branchA.id, dish.id)).toBe(99900);
    const [, before] = await history(seed.branchA.id);
    // Owners may approve their own (decision D4).
    const back = await owner<{ selfApproved: boolean }>("POST", `/branches/${seed.branchA.id}/rollback`, { publicationId: before!.id });
    expect(back.selfApproved).toBe(true);
    expect(livePrice(seed.branchA.id, dish.id)).toBe(dish.price);
    const draft = await owner<{ id: string; priceOverride: number | null }[]>("GET", `/branches/${seed.branchA.id}/products`);
    expect(draft.find((p) => p.id === dish.id)!.priceOverride).toBeNull();
    expect((await raw("owner", "POST", `/branches/${seed.branchA.id}/rollback`, { publicationId: pub.publicationId, restoreDraft: false })).status).toBe(200);
    expect(livePrice(seed.branchA.id, dish.id)).toBe(99900);
    const kept = await owner<{ id: string; priceOverride: number | null }[]>("GET", `/branches/${seed.branchA.id}/products`);
    expect(kept.find((p) => p.id === dish.id)!.priceOverride).toBeNull();
  });

  it("drops a rollback approval once the branch is published again", async () => {
    const versions = await history(seed.branchA.id);
    const target = versions.find((v) => v.canRestore && v.id === first)!;
    const request = await brandMgr<{ id: string }>("POST", `/branches/${seed.branchA.id}/rollback-requests`, { publicationId: target.id });
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    const res = await raw("brand2@local.test", "POST", `/approval-requests/${request.id}/approve`);
    expect(res.status).toBe(409);
    expect((await raw("owner", "POST", `/branches/${seed.branchA.id}/rollback`, { publicationId: "pub_missing" })).status).toBe(404);
    const live = versions.find((v) => v.live)!;
    expect((await raw("owner", "GET", `/branches/${seed.branchB.id}/rollback/${live.id}`)).status).toBe(404);
  });
});

describe("catalog history", () => {
  it("lists each published catalog once, newest first", async () => {
    const versions = await owner<{ publicationId: string; branchIds: string[]; matchesDraft: boolean; changes: string[] }[]>("GET", `/brands/${seed.brandId}/catalog/history`);
    expect(versions).toHaveLength(2);
    expect(versions[1]!.branchIds.sort()).toEqual([seed.branchA.id, seed.branchB.id].sort());
    expect(versions[0]!.matchesDraft).toBe(true);
    expect(versions[0]!.changes).toEqual([expect.stringMatching(/: price \d+ → \d+$/)]);
  });

  it("restores into the draft, and each branch's next publish asks for approval", async () => {
    const dish = dishes[0]!;
    await owner("POST", `/branches/${seed.branchB.id}/publish`);
    expect(livePrice(seed.branchB.id, dish.id)).toBe(dish.price + 5000);
    const [, oldest] = await owner<{ publicationId: string }[]>("GET", `/brands/${seed.brandId}/catalog/history`);
    expect((await raw("branch@local.test", "POST", `/brands/${seed.brandId}/catalog/restore`, { publicationId: oldest!.publicationId })).status).toBe(403);
    const restored = await brandMgr<{ dishesChanged: string[]; dishesAddedSince: string[] }>("POST", `/brands/${seed.brandId}/catalog/restore`, { publicationId: oldest!.publicationId });
    expect(restored.dishesChanged).toEqual([dish.id]);
    expect(restored.dishesAddedSince).toEqual([]);
    const catalog = await owner<{ products: { id: string; price: number }[] }>("GET", `/brands/${seed.brandId}/catalog`);
    expect(catalog.products.find((p) => p.id === dish.id)!.price).toBe(dish.price);
    expect(livePrice(seed.branchB.id, dish.id)).toBe(dish.price + 5000);

    // Whoever restored is the author of the price change, so someone else approves it.
    expect((await raw("brand@local.test", "POST", `/branches/${seed.branchB.id}/publish`)).status).toBe(409);
    const request = await brandMgr<{ id: string; categories: string[] }>("POST", `/branches/${seed.branchB.id}/approval-requests`, {});
    expect(request.categories).toEqual(["price.master"]);
    await brandMgr2("POST", `/approval-requests/${request.id}/approve`);
    await brandMgr("POST", `/branches/${seed.branchB.id}/publish`);
    expect(livePrice(seed.branchB.id, dish.id)).toBe(dish.price);
    const log = await owner<{ action: string; entity: string }[]>("GET", "/audit?entity=brand");
    expect(log.some((e) => e.action === "restore")).toBe(true);
  });
  it("keeps dishes added since in the sections they were put in", async () => {
    const { products, categories, placements } = schema;
    const [section] = await dbHandle.db.select().from(categories).where(eq(categories.brandId, seed.brandId)).orderBy(asc(categories.sort)).limit(1);
    await dbHandle.db.insert(products).values({ id: "prd_added_since", brandId: seed.brandId, nameEn: "New dish", nameAr: "طبق جديد", price: 10000 });
    await dbHandle.db.insert(placements).values({ categoryId: section!.id, productId: "prd_added_since", sort: 999 });
    const [, oldest] = await owner<{ publicationId: string }[]>("GET", `/brands/${seed.brandId}/catalog/history`);
    const restored = await owner<{ dishesAddedSince: string[]; sectionsChanged: string[] }>("POST", `/brands/${seed.brandId}/catalog/restore`, { publicationId: oldest!.publicationId });
    expect(restored.dishesAddedSince).toEqual(["prd_added_since"]);
    expect(restored.sectionsChanged).toContain(section!.id);
    const placed = await dbHandle.db.select().from(placements).where(eq(placements.categoryId, section!.id)).orderBy(asc(placements.sort));
    expect(placed.at(-1)!.productId).toBe("prd_added_since");
  });
});
