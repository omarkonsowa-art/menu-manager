import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { schema } from "@menu/db";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import type { PublicBranch, PublicDeliveryMatch } from "../apps/api/src/routes/public-brands";
import { client, seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** The store apps' first open: a brand's branches that take online orders, and which one delivers to a pin. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const roushdy = { lat: 31.2265, lng: 29.9497 };
const smouha = { lat: 31.2156, lng: 29.9406 };
const sidiGaber = { lat: 31.2196, lng: 29.9425 }; // ~1 km from Roushdy, ~0.5 km from Smouha
const cairo = { lat: 30.0444, lng: 31.2357 };

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let guest: ApiCall;

type Answer = { brand: { slug: string; name: { en: string; ar: string }; currency: string; defaultLocale: string }; branches: PublicBranch[]; delivery?: PublicDeliveryMatch };
const list = (q = "") => guest<Answer>("GET", `/public/brands/seekh-mashwy/branches${q}`);
const at = (p: { lat: number; lng: number }) => list(`?lat=${p.lat}&lng=${p.lng}`);
const status = (p: Promise<unknown>) => p.then(() => 200, (e: { status: number }) => e.status);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  guest = client(api);
});
afterAll(() => dbHandle.close());

describe("GET /public/brands/:slug/branches", () => {
  it("lists no branch until online ordering is switched on, and 404s unknown brands", async () => {
    const empty = await list();
    expect(empty.brand).toEqual({ slug: "seekh-mashwy", name: { en: "Seekh Mashwy", ar: "سيخ مشوي" }, currency: "EGP", defaultLocale: "ar" });
    expect(empty.branches).toEqual([]);
    expect(empty.delivery).toBeUndefined();
    expect(await status(guest("GET", "/public/brands/nothere/branches"))).toBe(404);
    expect(await status(guest("GET", "/public/brands/Bad%20Slug/branches"))).toBe(404);
  });

  it("lists ordering branches with their menu token, in the order they were made", async () => {
    await accounts.owner("PUT", `/orders/online/${seed.branchA.id}`, { on: true });
    let answer = await list();
    expect(answer.branches).toEqual([
      { id: seed.branchA.id, name: { en: "Test Branch A", ar: "الفرع التجريبي أ" }, token: seed.branchA.qrToken, phone: null, whatsapp: null, hours: { en: null, ar: null }, location: null, zones: false },
    ]);
    await accounts.owner("PUT", `/orders/online/${seed.branchB.id}`, { on: true });
    answer = await list();
    expect(answer.branches.map((b) => b.id)).toEqual([seed.branchA.id, seed.branchB.id]);
    // Table codes are dine-in: the token is always the whole-branch code.
    expect(answer.branches[1]!.token).toBe(seed.branchB.qrToken);
  });

  it("leaves out a branch with no active whole-branch code", async () => {
    await dbHandle.db.update(schema.qrCodes).set({ active: false }).where(eq(schema.qrCodes.token, seed.branchB.qrToken));
    expect((await list()).branches.map((b) => b.id)).toEqual([seed.branchA.id]);
    await dbHandle.db.update(schema.qrCodes).set({ active: true }).where(eq(schema.qrCodes.token, seed.branchB.qrToken));
  });

  it("without zones, picks the only or nearest pinned branch, free", async () => {
    // Two unpinned branches: the guest has to choose.
    expect((await at(sidiGaber)).delivery).toEqual({ deliverable: true, branchId: null, zone: null, deliveryFee: 0, minOrder: null, freeOver: null, distanceM: null });
    await accounts.owner("PUT", `/branches/${seed.branchA.id}/location`, { address: null, ...roushdy });
    await accounts.owner("PUT", `/branches/${seed.branchB.id}/location`, { address: null, ...smouha });
    const answer = await at(sidiGaber);
    expect(answer.branches[0]!.location).toEqual(roushdy);
    expect(answer.delivery).toMatchObject({ deliverable: true, branchId: seed.branchB.id, deliveryFee: 0 });
    expect(answer.delivery!.distanceM).toBeGreaterThan(300);
    expect(answer.delivery!.distanceM).toBeLessThan(800);
  });

  it("with zones, the covering branch delivers at its zone fee, and far pins are refused", async () => {
    await accounts.admin("PUT", `/platform/organizations/${accounts.orgId}/modules/dispatch`, { active: true });
    await accounts.owner("POST", `/dispatch/branches/${seed.branchA.id}/zones`, { nameEn: "Roushdy 3 km", nameAr: "رشدي ٣ كم", kind: "radius", radiusM: 3000, deliveryFee: 1500, minOrder: 10000, freeOver: 40000 });
    const answer = await at(sidiGaber);
    expect(answer.branches.find((b) => b.id === seed.branchA.id)!.zones).toBe(true);
    expect(answer.delivery).toMatchObject({ deliverable: true, branchId: seed.branchA.id, deliveryFee: 1500, minOrder: 10000, freeOver: 40000, zone: { nameEn: "Roushdy 3 km" } });
    expect((await at(cairo)).delivery).toMatchObject({ deliverable: false, branchId: null });
  });

  it("refuses half or bad pins, and never caches a pin answer", async () => {
    expect(await status(list(`?lat=${sidiGaber.lat}`))).toBe(400);
    expect(await status(list("?lat=abc&lng=29.9"))).toBe(400);
    expect(await status(list("?lat=91&lng=29.9"))).toBe(400);
    const plain = await api.request("/api/public/brands/seekh-mashwy/branches");
    expect(plain.headers.get("cache-control")).toBe("public, max-age=60");
    const pinned = await api.request(`/api/public/brands/seekh-mashwy/branches?lat=${sidiGaber.lat}&lng=${sidiGaber.lng}`);
    expect(pinned.headers.get("cache-control")).toBe("no-store");
  });

  it("finds a brand saved with capital letters by its lowercase name", async () => {
    await dbHandle.db.update(schema.brands).set({ slug: "Seekh-Mashwy" }).where(eq(schema.brands.slug, "seekh-mashwy"));
    try {
      expect((await list()).brand.name.en).toBe("Seekh Mashwy");
    } finally {
      await dbHandle.db.update(schema.brands).set({ slug: "seekh-mashwy" }).where(eq(schema.brands.slug, "Seekh-Mashwy"));
    }
  });

  it("hides a suspended organization's brand", async () => {
    await dbHandle.db.update(schema.organizations).set({ status: "suspended" }).where(eq(schema.organizations.id, accounts.orgId));
    expect(await status(list())).toBe(404);
    await dbHandle.db.update(schema.organizations).set({ status: "active" }).where(eq(schema.organizations.id, accounts.orgId));
  });
});
