import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { asc, eq, inArray } from "drizzle-orm";
import { readMenuWorkbook, writeMenuWorkbook, type SourceRow } from "@menu/importer";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import type { ImportPlan } from "../apps/api/src/imports";
import { memoryStore } from "./helpers";

/**
 * Imports that really change things, and undoing them (audit retest P1 #1): real updates to names,
 * descriptions, prices and options; a sheet mixing new and existing dishes; and undo after other
 * edits. Each undo is checked against a full snapshot of the brand's catalog: every dish's fields,
 * every section's name and position, every placement in order, and every option.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let token: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let rows: SourceRow[];

const { categories, placements, products, optionGroups, options, branchProducts } = schema;

const raw = async (method: string, path: string, body?: unknown) =>
  api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });

const sheet = async (list: SourceRow[]) => {
  const bytes = await writeMenuWorkbook(list.map((r) => ({ categoryEn: r.categoryEn, categoryAr: r.categoryAr, nameEn: r.nameEn, nameAr: r.nameAr, descriptionEn: r.descriptionEn, descriptionAr: r.descriptionAr, price: r.price, additions: r.additions })));
  const form = new FormData();
  form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], "changes.xlsx"));
  return owner<{ id: string }>("POST", `/brands/${seed.brandId}/imports`, form);
};

/** The whole catalog of the brand, in a form two moments can be compared by. */
async function snapshot() {
  const db = dbHandle.db;
  const cats = await db.select().from(categories).where(eq(categories.brandId, seed.brandId)).orderBy(asc(categories.sort), asc(categories.id));
  const prods = await db.select().from(products).where(eq(products.brandId, seed.brandId)).orderBy(asc(products.id));
  const place = cats.length ? await db.select().from(placements).where(inArray(placements.categoryId, cats.map((c) => c.id))).orderBy(asc(placements.categoryId), asc(placements.sort), asc(placements.productId)) : [];
  const groups = prods.length ? await db.select().from(optionGroups).where(inArray(optionGroups.productId, prods.map((p) => p.id))).orderBy(asc(optionGroups.id)) : [];
  const opts = groups.length ? await db.select().from(options).where(inArray(options.groupId, groups.map((g) => g.id))).orderBy(asc(options.id)) : [];
  const overrides = await db.select().from(branchProducts).where(inArray(branchProducts.branchId, [seed.branchA.id, seed.branchB.id])).orderBy(asc(branchProducts.branchId), asc(branchProducts.productId));
  return {
    sections: cats.map((c) => [c.id, c.nameEn, c.nameAr, c.sort]),
    dishes: prods.map((p) => [p.id, p.nameEn, p.nameAr, p.descriptionEn, p.descriptionAr, p.price, p.archivedAt]),
    placements: place.map((p) => [p.categoryId, p.productId, p.sort]),
    groups: groups.map((g) => [g.id, g.productId, g.kind, g.nameEn, g.nameAr, g.sort]),
    options: opts.map((o) => [o.id, o.groupId, o.nameEn, o.nameAr, o.price, o.sort]),
    branches: overrides.map((o) => [o.branchId, o.productId, o.priceOverride, o.availability]),
  };
}

const dishNamed = async (nameEn: string) => (await dbHandle.db.select().from(products).where(eq(products.nameEn, nameEn)))[0]!;
const optionsOf = async (productId: string) => {
  const groups = await dbHandle.db.select().from(optionGroups).where(eq(optionGroups.productId, productId));
  return groups.length ? (await dbHandle.db.select().from(options).where(inArray(options.groupId, groups.map((g) => g.id))).orderBy(asc(options.sort))).map((o) => ({ en: o.nameEn, price: o.price })) : [];
};
const undo = async (jobId: string) => {
  const res = await raw("POST", `/imports/${jobId}/undo`);
  return { status: res.status, body: (await res.json()) as { error?: string } };
};

/** A dish with additions, listed once in the sheet; and two plain dishes from two other sections. */
let withOptions: SourceRow;
let plainA: SourceRow;
let plainB: SourceRow;

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  token = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  rows = await readMenuWorkbook(new Uint8Array(readFileSync(xlsx)));
  const once = (r: SourceRow) => rows.filter((x) => x.nameEn.trim().toLowerCase() === r.nameEn.trim().toLowerCase()).length === 1;
  withOptions = rows.find((r) => r.additions.length >= 2 && r.additions.every((a) => a.price != null) && r.price != null && once(r))!;
  const plain = rows.filter((r) => !r.additions.length && r.price != null && once(r) && r.categoryEn !== withOptions.categoryEn);
  plainA = plain[0]!;
  plainB = plain.find((r) => r.categoryEn !== plainA.categoryEn)!;
  expect([withOptions, plainA, plainB].every(Boolean)).toBe(true);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("an import that updates fields", () => {
  it("previews, applies and undoes Arabic name, descriptions, price and option changes", async () => {
    const before = await snapshot();
    const dish = await dishNamed(withOptions.nameEn.trim());
    const oldOptions = await optionsOf(dish.id);
    const changed: SourceRow = {
      ...withOptions,
      nameAr: `${withOptions.nameAr} الجديد`,
      descriptionEn: "Charred over coals, served with bread",
      descriptionAr: "مشوي على الفحم ويقدم مع الخبز",
      price: withOptions.price! + 10,
      additions: [{ ...withOptions.additions[0]!, price: withOptions.additions[0]!.price! + 5 }, ...withOptions.additions.slice(1), { en: "Extra tahini", ar: "طحينة إضافية", price: 15 }],
    };
    const job = await sheet([changed]);
    const plan = await owner<ImportPlan>("GET", `/imports/${job.id}/plan?mode=update`);
    expect(plan.dishes.updated).toHaveLength(1);
    expect(plan.dishes.updated[0]!.fields.sort()).toEqual(["descriptionAr", "descriptionEn", "nameAr", "price"]);
    expect(plan.dishes.updated[0]!.price).toEqual({ from: dish.price, to: dish.price! + 1000 });
    expect(plan.options.changed.map((o) => o.option.en)).toEqual([withOptions.additions[0]!.en.trim()]);
    expect(plan.options.added.map((o) => o.option.en)).toEqual(["Extra tahini"]);
    expect(plan.removals).toBe(0);

    const r = await owner<{ updated: number; created: number }>("POST", `/imports/${job.id}/accept`, { mode: "update" });
    expect(r).toMatchObject({ updated: 1, created: 0 });
    const after = await dishNamed(withOptions.nameEn.trim());
    expect(after).toMatchObject({ id: dish.id, nameAr: changed.nameAr.replace(/\s+/g, " ").trim(), descriptionEn: changed.descriptionEn, descriptionAr: changed.descriptionAr, price: dish.price! + 1000 });
    const newOptions = await optionsOf(dish.id);
    expect(newOptions.find((o) => o.en === withOptions.additions[0]!.en.trim())!.price).toBe(oldOptions[0]!.price + 500);
    expect(newOptions.find((o) => o.en === "Extra tahini")!.price).toBe(1500);
    // Both branches that sell it see it as waiting to publish.
    for (const b of [seed.branchA, seed.branchB]) expect((await owner<{ changes: unknown[] }>("GET", `/branches/${b.id}/changes`)).changes.length).toBeGreaterThan(0);

    expect((await undo(job.id)).status).toBe(200);
    expect(await snapshot()).toEqual(before);
    for (const b of [seed.branchA, seed.branchB]) expect((await owner<{ changes: unknown[] }>("GET", `/branches/${b.id}/changes`)).changes).toEqual([]);
  });
});

describe("a sheet mixing new and existing dishes", () => {
  const newInOld = () => ({ ...plainA, nameEn: "Import Test Kofta Wrap", nameAr: "راب كفتة تجريبي", price: 95, additions: [] });
  const newInNew = () => ({ ...plainB, categoryEn: "Import Test Specials", categoryAr: "عروض تجريبية", nameEn: "Import Test Platter", nameAr: "طبق تجريبي", price: 410, additions: [] });

  it("plans each kind of change, places new dishes at the end, and undo restores everything exactly", async () => {
    const before = await snapshot();
    const job = await sheet([{ ...plainA, price: plainA.price! + 3 }, plainB, newInOld(), newInNew()]);
    const plan = await owner<ImportPlan>("GET", `/imports/${job.id}/plan`);
    expect(plan.mode).toBe("merge");
    expect(plan.dishes.added.map((d) => d.name.en).sort()).toEqual(["Import Test Kofta Wrap", "Import Test Platter"]);
    expect(plan.dishes.updated.map((d) => d.name.en)).toEqual([plainA.nameEn.trim()]);
    expect(plan.dishes.unchanged).toBe(1);
    expect(plan.sections.added.map((s) => s.en)).toEqual(["Import Test Specials"]);
    expect(plan.removals).toBe(0);

    const r = await owner<{ created: number; updated: number; unchanged: number; categoriesCreated: number }>("POST", `/imports/${job.id}/accept`);
    expect(r).toMatchObject({ created: 2, updated: 1, unchanged: 1, categoriesCreated: 1 });
    const mid = await snapshot();
    // Existing sections keep every placement in order; the new dish goes after them.
    const sectionA = before.sections.find((s) => s[1] === plainA.categoryEn.trim())![0];
    const wasA = before.placements.filter((p) => p[0] === sectionA).map((p) => p[1]);
    const nowA = mid.placements.filter((p) => p[0] === sectionA).map((p) => p[1]);
    expect(nowA.slice(0, wasA.length)).toEqual(wasA);
    expect(nowA.slice(wasA.length)).toEqual([(await dishNamed("Import Test Kofta Wrap")).id]);
    // The new section comes after every existing one; the existing order is untouched.
    expect(mid.sections.slice(0, before.sections.length).map((s) => s[0])).toEqual(before.sections.map((s) => s[0]));
    expect(mid.sections.at(-1)![1]).toBe("Import Test Specials");

    expect((await undo(job.id)).status).toBe(200);
    expect(await snapshot()).toEqual(before);
  });
});

describe("undo after other edits", () => {
  it("keeps edits to dishes and branch prices the import didn't touch", async () => {
    const job = await sheet([{ ...plainA, price: plainA.price! + 4 }]);
    await owner("POST", `/imports/${job.id}/accept`, { mode: "update" });
    // Someone edits another dish and a branch price afterwards.
    const other = await dishNamed(plainB.nameEn.trim());
    await owner("PATCH", `/products/${other.id}`, { descriptionEn: "Edited after the import" });
    await owner("PUT", `/branches/${seed.branchA.id}/products/${other.id}`, { priceOverride: (other.price ?? 0) + 2500 });
    const expected = await snapshot();

    expect((await undo(job.id)).status).toBe(200);
    const now = await snapshot();
    const a = await dishNamed(plainA.nameEn.trim());
    // Only the imported dish moved back...
    expect(a.price).toBe(Math.round(plainA.price! * 100));
    // ...and everything else, the later edits included, is as it was just before the undo.
    const without = (s: Awaited<ReturnType<typeof snapshot>>) => ({ ...s, dishes: s.dishes.filter((d) => d[0] !== a.id) });
    expect(without(now)).toEqual(without(expected));
    expect((await dishNamed(plainB.nameEn.trim())).descriptionEn).toBe("Edited after the import");
  });

  it("won't undo over a later change to the dishes or order of a section the import changed", async () => {
    const sectionA = (await dbHandle.db.select().from(categories).where(eq(categories.nameEn, plainA.categoryEn.trim())))[0]!;
    const job = await sheet([{ ...plainA, nameEn: "Import Test Shish", nameAr: "شيش تجريبي", price: 120, additions: [] }]);
    await owner("POST", `/imports/${job.id}/accept`);
    // Afterwards someone puts another dish into that section.
    const other = await dishNamed(plainB.nameEn.trim());
    const was = (await dbHandle.db.select({ c: placements.categoryId }).from(placements).where(eq(placements.productId, other.id))).map((p) => p.c);
    await owner("PUT", `/products/${other.id}/sections`, { categoryIds: [...was, sectionA.id] });
    const expected = await snapshot();

    const res = await undo(job.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toContain(sectionA.nameEn);
    // Nothing was lost: the dish added later is still in the section.
    expect(await snapshot()).toEqual(expected);

    // Once the later change is taken back out, the import can be undone.
    await owner("PUT", `/products/${other.id}/sections`, { categoryIds: was });
    expect((await undo(job.id)).status).toBe(200);
    expect(await dbHandle.db.select().from(products).where(eq(products.nameEn, "Import Test Shish"))).toEqual([]);
  });

  it("won't undo over a later reorder of such a section either", async () => {
    const sectionA = (await dbHandle.db.select().from(categories).where(eq(categories.nameEn, plainA.categoryEn.trim())))[0]!;
    const job = await sheet([{ ...plainA, nameEn: "Import Test Kebab Roll", nameAr: "رول كباب تجريبي", price: 130, additions: [] }]);
    await owner("POST", `/imports/${job.id}/accept`);
    const ids = (await dbHandle.db.select({ id: placements.productId }).from(placements).where(eq(placements.categoryId, sectionA.id)).orderBy(asc(placements.sort))).map((p) => p.id);
    await owner("PUT", `/categories/${sectionA.id}/products`, { productIds: [...ids].reverse() });
    const res = await undo(job.id);
    expect(res.status).toBe(409);
    await owner("PUT", `/categories/${sectionA.id}/products`, { productIds: ids });
    expect((await undo(job.id)).status).toBe(200);
  });
});
