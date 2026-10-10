import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";
import { defaultDesign, designProblems } from "@menu/core";
import { renderMenu } from "../apps/guest/src/render";
import { nextRestock, runDueRestocks } from "../apps/api/src/restock";
import { NEXT_RELEASE_KEY } from "../apps/api/src/release-timer";

/** Everyday menu tools: discarding a draft, duplicating a dish, sold out for today only. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let store: ReturnType<typeof memoryStore>;
let api: ReturnType<typeof createApi>;
let owner: ApiCall;
let mailer: MemoryMailer;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
type Product = { id: string; price: number | null; active: boolean; priceOverride: number | null; availability: string };
type Pending = { changes: { category: string; text: string }[] };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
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

describe("sold out for today only", () => {
  it("comes back at 5 am on the branch's clock, even when marked after midnight", () => {
    // Cairo is UTC+3 in October 2026.
    expect(nextRestock(new Date("2026-10-10T08:00:00Z"), "Africa/Cairo").toISOString()).toBe("2026-10-11T02:00:00.000Z");
    expect(nextRestock(new Date("2026-10-10T22:30:00Z"), "Africa/Cairo").toISOString()).toBe("2026-10-11T02:00:00.000Z");
    expect(nextRestock(new Date("2026-10-11T02:00:00Z"), "Africa/Cairo").toISOString()).toBe("2026-10-12T02:00:00.000Z");
  });

  it("goes live now, then comes back by itself and goes live again", async () => {
    const b = seed.branchB.id;
    const dish = (await owner<Product[]>("GET", `/branches/${b}/products`)).find((p) => p.active && p.availability === "available")!;
    await store.kv.put(NEXT_RELEASE_KEY, "none");
    const r = await owner<{ availability: string; soldOutUntil: string; publishedAvailability: string | null }>("PUT", `/branches/${b}/products/${dish.id}`, { availability: "sold_out", forToday: true });
    expect(r.availability).toBe("sold_out");
    expect(r.publishedAvailability).not.toBeNull();
    expect(new Date(r.soldOutUntil).getTime()).toBeGreaterThan(Date.now());
    // The every-minute timer must look at the database again.
    expect(await store.kv.get(NEXT_RELEASE_KEY)).toBeNull();
    expect(store.liveSnapshot(b)!.products[dish.id]!.availability).toBe("sold_out");

    expect(await runDueRestocks(dbHandle.db, store, new Date())).toEqual([]);
    const done = await runDueRestocks(dbHandle.db, store, new Date(new Date(r.soldOutUntil).getTime() + 1000));
    expect(done).toEqual([{ branchId: b, productIds: [dish.id] }]);
    expect(store.liveSnapshot(b)!.products[dish.id]!.availability).toBe("available");
    const after = (await owner<(Product & { soldOutUntil: string | null })[]>("GET", `/branches/${b}/products`)).find((p) => p.id === dish.id)!;
    expect(after).toMatchObject({ availability: "available", soldOutUntil: null });
  });

  it("stays sold out when marked without for today, and a hand change cancels the timer", async () => {
    const b = seed.branchB.id;
    const [x, y] = (await owner<Product[]>("GET", `/branches/${b}/products`)).filter((p) => p.active && p.availability === "available");
    await owner("PUT", `/branches/${b}/products/${x!.id}`, { availability: "sold_out" });
    await owner("PUT", `/branches/${b}/products/${y!.id}`, { availability: "sold_out", forToday: true });
    await owner("PUT", `/branches/${b}/products/${y!.id}`, { availability: "hidden" });
    expect(await runDueRestocks(dbHandle.db, store, new Date(Date.now() + 3 * 86_400_000))).toEqual([]);
    const now = new Map((await owner<Product[]>("GET", `/branches/${b}/products`)).map((p) => [p.id, p]));
    expect(now.get(x!.id)!.availability).toBe("sold_out");
    expect(now.get(y!.id)!.availability).toBe("hidden");
  });
});

describe("branch info and the menu note", () => {
  it("shows opening hours, Wi-Fi and the brand's note near the end of the menu, after a publish", async () => {
    const b = seed.branchA.id;
    await owner("PATCH", `/branches/${b}`, { hoursEn: "Daily 12 pm – 2 am", hoursAr: "يوميًا ١٢ ظهرًا – ٢ صباحًا", wifiName: "Seekh-Guests", wifiPassword: "kofta2026" });
    const pending = await owner<Pending>("GET", `/branches/${b}/changes`);
    expect(pending.changes.some((c) => c.text === "Branch details changed")).toBe(true);
    await owner("POST", `/branches/${b}/publish`);
    const snap = store.liveSnapshot(b)!;
    expect(snap.branch.details).toEqual({ hours: { en: "Daily 12 pm – 2 am", ar: "يوميًا ١٢ ظهرًا – ٢ صباحًا" }, wifi: { name: "Seekh-Guests", password: "kofta2026" } });
    const withNote = { ...snap, brand: { ...snap.brand, design: snap.brand.design && { ...snap.brand.design, branding: { ...snap.brand.design.branding, note: { en: "Prices include VAT and 12% service.", ar: "الأسعار تشمل الضريبة وخدمة ١٢٪." } } } } };
    const en = renderMenu(withNote, "en", "tok", new Date());
    expect(en).toContain("Opening hours");
    expect(en).toContain("Seekh-Guests");
    expect(en).toContain("kofta2026");
    if (snap.brand.design) expect(en).toContain("Prices include VAT and 12% service.");
    const ar = renderMenu(withNote, "ar", "tok", new Date());
    expect(ar).toContain("مواعيد العمل");

    await owner("PATCH", `/branches/${b}`, { hoursEn: null, hoursAr: "", wifiName: null });
    await owner("POST", `/branches/${b}/publish`);
    expect(store.liveSnapshot(b)!.branch.details).toBeUndefined();
    expect(renderMenu(store.liveSnapshot(b)!, "en", "tok", new Date())).toContain('id="info" hidden');
  });

  it("checks the note's length", () => {
    const d = defaultDesign();
    expect(designProblems({ ...d, branding: { ...d.branding, note: { en: "x".repeat(301), ar: "" } } }).problems).toContain("The menu note must be 300 characters or fewer");
    expect(designProblems({ ...d, branding: { ...d.branding, note: { en: "VAT included", ar: "" } } }).problems).toEqual([]);
  });
});
