import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Everyday menu tools: discarding a draft, duplicating a dish. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let mailer: MemoryMailer;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
type Product = { id: string; price: number | null; active: boolean; priceOverride: number | null; availability: string };
type Pending = { changes: { category: string; text: string }[] };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  seed = await seedSeekhMashwy(owner, xlsx);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("discard unpublished changes", () => {
  it("puts the branch's own dishes and prices back, keeps sold-outs, and leaves master edits", async () => {
    const b = seed.branchA.id;
    const before = await owner<Product[]>("GET", `/branches/${b}/products`);
    const [a, c, d, m] = before.filter((p) => p.active && p.price != null);
    await owner("PUT", `/branches/${b}/products/${a!.id}`, { priceOverride: 77700 });
    await owner("PUT", `/branches/${b}/products/${c!.id}`, { active: false });
    await owner("PUT", `/branches/${b}/products/${d!.id}`, { availability: "sold_out" });
    await owner("PATCH", `/products/${m!.id}`, { price: m!.price! + 1000 });
    expect((await owner<Pending>("GET", `/branches/${b}/changes`)).changes.length).toBeGreaterThanOrEqual(3);

    const r = await owner<{ remaining: number; restoredFrom: string }>("POST", `/branches/${b}/discard`);
    expect(r.remaining).toBe(1);
    const left = await owner<Pending>("GET", `/branches/${b}/changes`);
    expect(left.changes).toEqual([expect.objectContaining({ category: "price.master" })]);

    const after = new Map((await owner<Product[]>("GET", `/branches/${b}/products`)).map((p) => [p.id, p]));
    expect(after.get(a!.id)!.priceOverride).toBeNull();
    expect(after.get(c!.id)!.active).toBe(true);
    expect(after.get(d!.id)!.availability).toBe("sold_out");
  });

  it("needs the permission to go back to a version", async () => {
    const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    const staffRole = roles.find((r) => r.starterKey === "staff")!.id;
    await owner("POST", "/team/members", { email: "staff@local.test", name: "staff", grants: [{ roleId: staffRole, scopeType: "branch", scopeId: seed.branchA.id }] });
    const token = await acceptInvite(api, tokenFromEmail(mailer, "staff@local.test", "invite"), LOCAL_PASSWORD);
    const res = await api.request(`/api/branches/${seed.branchA.id}/discard`, { method: "POST", headers: { authorization: `Bearer ${token}` } });
    expect(res.status).toBe(403);
  });
});

describe("duplicate a dish", () => {
  it("copies content, options and placement, but not SKU or branch activations", async () => {
    type Editor = { products: { id: string; nameEn: string; nameAr: string; price: number | null; sku: string | null }[]; categories: { id: string; productIds: string[] }[] };
    type Cat = { products: { id: string; name: { en: string }; optionGroups: { kind: string; name: { en: string }; options: { id: string; price: number }[] }[] }[]; categories: { id: string; productIds: string[] }[] };
    const cat = await owner<Cat>("GET", `/brands/${seed.brandId}/catalog`);
    const src = cat.products.find((p) => p.optionGroups.some((g) => g.options.length > 1))!;
    await owner("PATCH", `/products/${src.id}`, { sku: "SKU-1" });
    const copy = await owner<{ id: string; nameEn: string; nameAr: string; categoryIds: string[] }>("POST", `/products/${src.id}/duplicate`);
    expect(copy.nameEn).toBe(`${src.name.en} (copy)`);
    expect(copy.nameAr.endsWith("(نسخة)")).toBe(true);

    const after = await owner<Cat>("GET", `/brands/${seed.brandId}/catalog`);
    const dup = after.products.find((p) => p.id === copy.id)!;
    expect(dup.optionGroups.map((g) => [g.kind, g.name.en, g.options.map((o) => o.price)])).toEqual(src.optionGroups.map((g) => [g.kind, g.name.en, g.options.map((o) => o.price)]));
    expect(dup.optionGroups.flatMap((g) => g.options.map((o) => o.id)).some((id) => src.optionGroups.some((g) => g.options.some((o) => o.id === id)))).toBe(false);
    for (const c of after.categories.filter((c) => c.productIds.includes(src.id))) {
      expect(c.productIds[c.productIds.indexOf(src.id) + 1]).toBe(copy.id);
    }
    expect(copy.categoryIds.length).toBeGreaterThan(0);

    const editor = await owner<Editor>("GET", `/brands/${seed.brandId}/catalog/editor`);
    expect(editor.products.find((p) => p.id === copy.id)!.sku).toBeNull();
    const branch = await owner<{ id: string; active: boolean }[]>("GET", `/branches/${seed.branchA.id}/products`);
    expect(branch.find((p) => p.id === copy.id)?.active ?? false).toBe(false);
  });
});
