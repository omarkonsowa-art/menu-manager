import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import { checkSource, placementProblems, type MenuSnapshot } from "@menu/core";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { buildSource } from "../apps/api/src/approvals/changes";
import { renderMenu } from "../apps/guest/src/render";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Editing the master catalog by hand (PRD sections 3 and 4): new dishes and sections, several
 * placements of one dish, order, archive and restore, and internal SKU / POS references that never
 * reach guests.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

type Editor = {
  products: { id: string; name: { en: string; ar: string }; price: number | null; sku: string | null; posRef: string | null; archivedAt: string | null }[];
  categories: { id: string; name: { en: string; ar: string }; productIds: string[]; archivedAt: string | null }[];
};

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let owner: ApiCall;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let tokens: Record<string, string> = {};
let roleIds: Record<string, string>;

const status = async (who: string, method: string, path: string, body?: unknown) =>
  (await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body) })).status;
const editor = () => owner<Editor>("GET", `/brands/${seed.brandId}/catalog/editor`);
const publishA = () => owner("POST", `/branches/${seed.branchA.id}/publish`);
const live = (): MenuSnapshot => store.liveSnapshot(seed.branchA.id)!;
const sectionOf = (snap: MenuSnapshot, id: string) => snap.categories.find((c) => c.id === id);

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
  for (const [email, role, scopeType, scopeId] of [
    ["marketing@local.test", "marketing", "brand", seed.brandId],
    ["branch@local.test", "branch_manager", "branch", seed.branchA.id],
  ] as const) {
    await owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[role], scopeType, scopeId }] });
    tokens[role] = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  }
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("catalog editor", () => {
  let sectionId: string;
  let dishId: string;
  let otherSectionId: string;

  it("creates a section and a bilingual dish placed in two sections, with internal references", async () => {
    const section = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/categories`, { nameEn: "Bestsellers", nameAr: "الأكثر مبيعاً" });
    sectionId = section.id;
    otherSectionId = (await editor()).categories[0]!.id;
    const dish = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/products`, {
      nameEn: "Filetto",
      nameAr: "فيليتو",
      descriptionEn: "Grilled beef fillet",
      descriptionAr: "فيليه لحم مشوي",
      price: 14000,
      sku: "FIL-001",
      posRef: "POS-77",
      categoryIds: [sectionId, otherSectionId],
    });
    dishId = dish.id;

    const cat = await editor();
    const p = cat.products.find((x) => x.id === dishId)!;
    expect(p).toMatchObject({ name: { en: "Filetto", ar: "فيليتو" }, price: 14000, sku: "FIL-001", posRef: "POS-77", archivedAt: null });
    expect(cat.categories.find((c) => c.id === sectionId)!.productIds).toEqual([dishId]);
    expect(cat.categories.find((c) => c.id === otherSectionId)!.productIds.at(-1)).toBe(dishId);
    expect(cat.categories.at(-1)!.id).toBe(sectionId);

    // The ordinary catalog (used by publishing and the other pages) carries no internal references.
    const plain = await owner<{ products: Record<string, unknown>[] }>("GET", `/brands/${seed.brandId}/catalog`);
    expect(Object.keys(plain.products.find((x) => x.id === dishId)!)).not.toContain("sku");
  });

  it("publishes both placements with one identity, and never shows SKU or POS references to guests", async () => {
    await owner("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { active: true });
    await publishA();
    const snap = live();
    expect(sectionOf(snap, sectionId)!.productIds).toEqual([dishId]);
    expect(sectionOf(snap, otherSectionId)!.productIds).toContain(dishId);
    expect(snap.products[dishId]!.name.ar).toBe("فيليتو");
    const json = JSON.stringify(snap);
    const page = renderMenu(snap, "ar", "qr");
    for (const ref of ["FIL-001", "POS-77"]) {
      expect(json).not.toContain(ref);
      expect(page).not.toContain(ref);
    }
    expect(page).toContain(`data-product-id="${dishId}"`);
  });

  it("edits SKU and POS references with PATCH, and checks them", async () => {
    await owner("PATCH", `/products/${dishId}`, { sku: " FIL-002 ", posRef: null });
    const p = (await editor()).products.find((x) => x.id === dishId)!;
    expect(p).toMatchObject({ sku: "FIL-002", posRef: null });
    expect(await status("owner", "PATCH", `/products/${dishId}`, { sku: "x".repeat(65) })).toBe(400);
  });

  it("refuses a stale save instead of overwriting someone else's edit (AC08)", async () => {
    const opened = (await editor()).products.find((x) => x.id === dishId)!;
    // Someone else saves a new price after this editor opened the dish...
    await owner("PATCH", `/products/${dishId}`, { price: (opened.price ?? 0) + 500, was: { price: opened.price } });
    // ...so a save that started from the old price is refused, and theirs stays.
    expect(await status("owner", "PATCH", `/products/${dishId}`, { price: (opened.price ?? 0) + 900, was: { price: opened.price } })).toBe(409);
    expect((await editor()).products.find((x) => x.id === dishId)!.price).toBe((opened.price ?? 0) + 500);
    // A field nobody else touched still saves.
    expect(await status("owner", "PATCH", `/products/${dishId}`, { sku: "FIL-003", was: { sku: opened.sku } })).toBe(200);
  });

  it("renames and reorders sections, and reorders dishes inside a section", async () => {
    await owner("PATCH", `/categories/${sectionId}`, { nameEn: "Best sellers" });
    const before = (await editor()).categories.filter((c) => !c.archivedAt).map((c) => c.id);
    const order = [sectionId, ...before.filter((id) => id !== sectionId)];
    await owner("PUT", `/brands/${seed.brandId}/categories/order`, { categoryIds: order });
    expect(await status("owner", "PUT", `/brands/${seed.brandId}/categories/order`, { categoryIds: order.slice(1) })).toBe(400);

    const other = (await editor()).categories.find((c) => c.id === otherSectionId)!;
    const dishes = [dishId, ...other.productIds.filter((id) => id !== dishId)];
    await owner("PUT", `/categories/${otherSectionId}/products`, { productIds: dishes });
    expect(await status("owner", "PUT", `/categories/${otherSectionId}/products`, { productIds: [dishId] })).toBe(dishes.length > 1 ? 400 : 200);

    const changes = await owner<{ changes: { category: string; text: string }[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.changes.map((c) => c.text)).toEqual(expect.arrayContaining(["Section renamed: Bestsellers → Best sellers", "Sections added, removed or reordered"]));
    await publishA();
    const snap = live();
    expect(snap.categories[0]!.id).toBe(sectionId);
    expect(snap.categories[0]!.name.en).toBe("Best sellers");
    expect(sectionOf(snap, otherSectionId)!.productIds[0]).toBe(dishId);
  });

  it("removes one placement and keeps the dish in its other section", async () => {
    await owner("DELETE", `/categories/${otherSectionId}/products/${dishId}`);
    expect(await status("owner", "DELETE", `/categories/${otherSectionId}/products/${dishId}`)).toBe(404);
    await publishA();
    expect(sectionOf(live(), otherSectionId)!.productIds).not.toContain(dishId);
    expect(sectionOf(live(), sectionId)!.productIds).toEqual([dishId]);
    await owner("PUT", `/products/${dishId}/sections`, { categoryIds: [sectionId, otherSectionId] });
    expect((await editor()).categories.find((c) => c.id === otherSectionId)!.productIds.at(-1)).toBe(dishId);
  });

  it("archives a dish: it leaves the menu on the next publish, and restore brings it back where it was", async () => {
    await owner("POST", `/products/${dishId}/archive`);
    const changes = await owner<{ changes: { text: string }[]; problems: string[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.changes.map((c) => c.text)).toContain("Filetto: removed from the menu");
    expect(changes.problems).toEqual([]);
    expect(live().products[dishId]).toBeDefined(); // still live until published
    await publishA();
    expect(live().products[dishId]).toBeUndefined();
    expect(sectionOf(live(), sectionId)).toBeUndefined(); // empty section drops out

    const cat = await editor();
    expect(cat.products.find((x) => x.id === dishId)!.archivedAt).not.toBeNull();
    expect(cat.categories.find((c) => c.id === sectionId)!.productIds).toEqual([dishId]);
    const branch = await owner<{ id: string }[]>("GET", `/branches/${seed.branchA.id}/products`);
    expect(branch.some((x) => x.id === dishId)).toBe(false);

    // Section order still works while an archived dish sits in the section.
    await owner("PUT", `/categories/${sectionId}/products`, { productIds: [] });

    await owner("POST", `/products/${dishId}/restore`);
    await publishA();
    expect(sectionOf(live(), sectionId)!.productIds).toEqual([dishId]);
    expect(sectionOf(live(), otherSectionId)!.productIds).toContain(dishId);
  });

  it("archives a section: its dishes stay in their other sections, and restore brings it back", async () => {
    await owner("POST", `/categories/${sectionId}/archive`);
    await publishA();
    expect(sectionOf(live(), sectionId)).toBeUndefined();
    expect(sectionOf(live(), otherSectionId)!.productIds).toContain(dishId);
    const live_ = (await editor()).categories.filter((c) => !c.archivedAt).map((c) => c.id);
    await owner("PUT", `/brands/${seed.brandId}/categories/order`, { categoryIds: [...live_].reverse() });
    await owner("POST", `/categories/${sectionId}/restore`);
    await publishA();
    expect(sectionOf(live(), sectionId)!.productIds).toEqual([dishId]);
    expect(live().categories.at(-1)!.id).toBe(sectionId);
  });

  it("checks names and ids", async () => {
    expect(await status("owner", "POST", `/brands/${seed.brandId}/products`, { nameEn: " ", nameAr: "" })).toBe(400);
    expect(await status("owner", "POST", `/brands/${seed.brandId}/products`, { nameEn: "X", price: 1.5 })).toBe(400);
    expect(await status("owner", "POST", `/brands/${seed.brandId}/products`, { nameEn: "X", categoryIds: ["cat_nope"] })).toBe(404);
    expect(await status("owner", "POST", `/brands/${seed.brandId}/categories`, { nameEn: "" })).toBe(400);
    expect(await status("owner", "PATCH", `/categories/cat_nope`, { nameEn: "X" })).toBe(404);
  });

  it("uses the existing capabilities and logs edits so their authors count for approvals", async () => {
    // Marketing has catalog.view but not catalog.edit; a branch manager has no menu.edit.
    expect(await status("marketing", "POST", `/brands/${seed.brandId}/products`, { nameEn: "Nope" })).toBe(403);
    expect(await status("marketing", "POST", `/brands/${seed.brandId}/categories`, { nameEn: "Nope" })).toBe(403);
    expect(await status("marketing", "POST", `/products/${dishId}/archive`)).toBe(403);
    expect(await status("branch_manager", "PUT", `/products/${dishId}/sections`, { categoryIds: [] })).toBe(403);
    expect(await status("marketing", "GET", `/brands/${seed.brandId}/catalog/editor`)).toBe(200);

    const { auditLog } = schema;
    const created = await dbHandle.db.select().from(auditLog).where(and(eq(auditLog.entity, "product"), eq(auditLog.entityId, dishId), eq(auditLog.action, "create")));
    expect(created).toHaveLength(1);
    expect(created[0]!.brandId).toBe(seed.brandId);
    const sectionEdits = await dbHandle.db.select().from(auditLog).where(and(eq(auditLog.entity, "brand"), eq(auditLog.entityId, seed.brandId), eq(auditLog.action, "update")));
    expect(sectionEdits.length).toBeGreaterThan(3);
  });
});

describe("placements pointing at missing dishes", () => {
  it("block publishing with an error naming the section and the dish", async () => {
    const source = (await buildSource(dbHandle.db, seed.branchA.id))!;
    expect(placementProblems(source)).toEqual([]);
    const broken = { ...source, categories: [{ id: "c1", name: { en: "Grill", ar: "مشويات" }, productIds: ["prd_gone"] }] };
    expect(placementProblems(broken)).toEqual([expect.stringMatching(/^Section "Grill" places a dish that no longer exists \(prd_gone\)/)]);
    expect(checkSource(broken).problems).toEqual(expect.arrayContaining([expect.stringContaining("prd_gone")]));
  });
});
