import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { asc, eq } from "drizzle-orm";
import { readMenuWorkbook, writeMenuWorkbook, type SourceRow } from "@menu/importer";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import type { ImportPlan } from "../apps/api/src/imports";
import { memoryStore } from "./helpers";

/**
 * Importing a sheet into a catalog that already has dishes (audit P1 #1): a one-dish sheet must
 * never quietly empty the rest of its section. Merge, update and replace are explicit, the plan
 * lists every addition, update and removal with its section and branches, removals need
 * confirming, and one import can be undone on its own.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let token: string;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let rows: SourceRow[];

const raw = async (method: string, path: string, body?: unknown) =>
  api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });

const sheet = async (list: SourceRow[]) => {
  const bytes = await writeMenuWorkbook(
    list.map((r) => ({ categoryEn: r.categoryEn, categoryAr: r.categoryAr, nameEn: r.nameEn, nameAr: r.nameAr, descriptionEn: r.descriptionEn, descriptionAr: r.descriptionAr, price: r.price, additions: r.additions })),
  );
  const form = new FormData();
  form.set("file", new File([bytes as Uint8Array<ArrayBuffer>], "one dish.xlsx"));
  return owner<{ id: string }>("POST", `/brands/${seed.brandId}/imports`, form);
};

const { categories, placements, products } = schema;
const sectionId = async (nameEn: string) => (await dbHandle.db.select().from(categories).where(eq(categories.nameEn, nameEn)))[0]!.id;
const placed = async (categoryId: string) =>
  (await dbHandle.db.select({ productId: placements.productId, sort: placements.sort }).from(placements).where(eq(placements.categoryId, categoryId)).orderBy(asc(placements.sort))).map((p) => `${p.productId}:${p.sort}`);
const sectionOrder = async () => (await dbHandle.db.select({ id: categories.id, sort: categories.sort }).from(categories).where(eq(categories.brandId, seed.brandId)).orderBy(asc(categories.sort))).map((c) => c.id);

/** The first section that lists several dishes, and its first row. */
let section: { en: string; first: SourceRow; count: number };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  token = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  rows = await readMenuWorkbook(new Uint8Array(readFileSync(xlsx)));
  const counts = new Map<string, SourceRow[]>();
  for (const r of rows) counts.set(r.categoryEn.trim(), [...(counts.get(r.categoryEn.trim()) ?? []), r]);
  const [en, list] = [...counts.entries()].find(([, l]) => l.length >= 4)!;
  section = { en, first: list[0]!, count: list.length };
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("importing one dish into an existing catalog", () => {
  it("merge (the default) leaves the rest of the section, its order and the branch drafts alone", async () => {
    const cat = await sectionId(section.en);
    const before = await placed(cat);
    const order = await sectionOrder();
    expect(before.length).toBeGreaterThan(1);
    const job = await sheet([section.first]);
    const plan = await owner<ImportPlan>("GET", `/imports/${job.id}/plan`);
    expect(plan.mode).toBe("merge");
    expect(plan.removals).toBe(0);
    expect(plan.placements.removed).toEqual([]);
    expect(plan.placements.added).toEqual([]);
    expect(plan.dishes.unchanged).toBe(1);
    expect(plan.branches).toEqual([]);
    const r = await owner<{ unchanged: number; placementsRemoved: number }>("POST", `/imports/${job.id}/accept`);
    expect(r).toMatchObject({ unchanged: 1, placementsRemoved: 0 });
    expect(await placed(cat)).toEqual(before);
    expect(await sectionOrder()).toEqual(order);
    const changes = await owner<{ changes: unknown[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.changes).toEqual([]);
  });

  it("replace lists what leaves the section and on which branches, and needs that confirmed", async () => {
    const cat = await sectionId(section.en);
    const before = await placed(cat);
    const job = await sheet([section.first]);
    const plan = await owner<ImportPlan>("GET", `/imports/${job.id}/plan?mode=replace`);
    expect(plan.placements.removed.length).toBe(before.length - 1);
    expect(plan.placements.removed[0]!.section.en).toBe(section.en);
    expect(plan.removals).toBe(before.length - 1);
    expect(plan.branches.map((b) => b.name.en).sort()).toEqual(["Test Branch A", "Test Branch B"]);
    expect(plan.placements.removed[0]!.branches.sort()).toEqual([seed.branchA.id, seed.branchB.id].sort());

    const refused = await raw("POST", `/imports/${job.id}/accept`, { mode: "replace" });
    expect(refused.status).toBe(409);
    expect(await placed(cat)).toEqual(before);

    const r = await owner<{ placementsRemoved: number }>("POST", `/imports/${job.id}/accept`, { mode: "replace", confirmRemovals: true });
    expect(r.placementsRemoved).toBe(before.length - 1);
    expect((await placed(cat)).length).toBe(1);

    // Undo puts exactly that section back.
    const last = await owner<{ last: { id: string } | null }>("GET", `/brands/${seed.brandId}/imports/last`);
    expect(last.last?.id).toBe(job.id);
    await owner("POST", `/imports/${job.id}/undo`);
    expect(await placed(cat)).toEqual(before);
    expect((await raw("POST", `/imports/${job.id}/undo`)).status).toBe(409);
    const changes = await owner<{ changes: unknown[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.changes).toEqual([]);
  });

  it("merge adds a new dish at the end of its section; update leaves new dishes out", async () => {
    const cat = await sectionId(section.en);
    const before = await placed(cat);
    const fresh: SourceRow = { ...section.first, nameEn: "Import Test Plate", nameAr: "طبق اختبار", price: 123, additions: [] };

    const upd = await sheet([fresh]);
    const updPlan = await owner<ImportPlan>("GET", `/imports/${upd.id}/plan?mode=update`);
    expect(updPlan.dishes.skipped.map((d) => d.name.en)).toEqual(["Import Test Plate"]);
    expect(updPlan.placements.added).toEqual([]);

    const job = await sheet([fresh]);
    const plan = await owner<ImportPlan>("GET", `/imports/${job.id}/plan`);
    expect(plan.dishes.added.map((d) => d.name.en)).toEqual(["Import Test Plate"]);
    expect(plan.placements.added).toMatchObject([{ section: { en: section.en }, dish: { en: "Import Test Plate" }, branches: [] }]);
    await owner("POST", `/imports/${job.id}/accept`, { mode: "merge" });
    const after = await placed(cat);
    expect(after.slice(0, before.length)).toEqual(before);
    expect(after.length).toBe(before.length + 1);

    await owner("POST", `/imports/${job.id}/undo`);
    expect(await placed(cat)).toEqual(before);
    expect(await dbHandle.db.select().from(products).where(eq(products.nameEn, "Import Test Plate"))).toEqual([]);
  });

  it("reports a price update with the branches it reaches, and won't undo over a later edit", async () => {
    const job = await sheet([{ ...section.first, price: (section.first.price ?? 0) + 7 }]);
    const plan = await owner<ImportPlan>("GET", `/imports/${job.id}/plan?mode=update`);
    expect(plan.dishes.updated).toHaveLength(1);
    expect(plan.dishes.updated[0]!.fields).toContain("price");
    expect(plan.dishes.updated[0]!.branches.sort()).toEqual([seed.branchA.id, seed.branchB.id].sort());
    await owner("POST", `/imports/${job.id}/accept`, { mode: "update" });
    const [dish] = await dbHandle.db.select().from(products).where(eq(products.nameEn, section.first.nameEn.trim()));
    await new Promise((r) => setTimeout(r, 5));
    await owner("PATCH", `/products/${dish!.id}`, { descriptionEn: "Edited after the import" });
    const res = await raw("POST", `/imports/${job.id}/undo`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toContain(dish!.nameEn);
  });

  it("rejects an unknown mode", async () => {
    const job = await sheet([section.first]);
    expect((await raw("GET", `/imports/${job.id}/plan?mode=wipe`)).status).toBe(400);
  });
});
