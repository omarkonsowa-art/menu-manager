import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { buildSnapshot, checkSource, localToInstant, menuAt, type CatalogProduct, type MenuSnapshot, type Schedule, type SnapshotInput } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { renderMenu } from "../apps/guest/src/render";
import { offNow } from "../apps/guest/src/view";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Hours on single dishes (PRD section 4): one-time date ranges and weekly windows, [start, end),
 * read in each branch's IANA timezone. Set once on the master catalog; the guest page hides the
 * dish outside its hours, refreshes at the boundary, and marks it on the guest's Order.
 */
const CAIRO = "Africa/Cairo";
const at = (local: string, tz = CAIRO) => localToInstant(local, tz);
const L = (en: string) => ({ en, ar: en });

const breakfastOnly: Schedule = { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "12:00" }] };
const eidWeek: Schedule = { from: "2026-03-20T00:00", until: "2026-03-27T00:00" };

const dish = (id: string, schedule?: Schedule): CatalogProduct => ({ id, name: L(id), description: L(""), price: 5000, imageUrl: null, optionGroups: [], ...(schedule ? { schedule } : {}) });

const input = (extra: Partial<SnapshotInput> = {}): SnapshotInput => ({
  publicationId: "pub",
  publishedAt: "2026-01-01T00:00:00Z",
  brand: { id: "b", slug: "b", name: L("Brand"), defaultLocale: "en", currency: "EGP", theme: { primary: "", background: "", surface: "", text: "", fontEn: "", fontAr: "" }, notice: null },
  branch: { id: "br", slug: "br", name: L("Branch"), timezone: CAIRO },
  categories: [
    { id: "mains", name: L("Mains"), productIds: ["foul", "kofta"] },
    { id: "eid", name: L("Eid specials"), productIds: ["kahk"] },
  ],
  products: [dish("foul", breakfastOnly), dish("kofta"), dish("kahk", eidWeek)],
  branchStates: ["foul", "kofta", "kahk"].map((productId) => ({ productId, availability: "available" as const, priceOverride: null, optionPriceOverrides: {} })),
  ...extra,
});

const shown = (snap: MenuSnapshot, when: Date) => menuAt(snap, when).categories.flatMap((c) => c.productIds);

describe("dish hours: when a dish is on", () => {
  const snap = buildSnapshot(input());

  it("are carried in the published snapshot only for dishes that have them", () => {
    expect(snap.products.foul!.schedule).toEqual(breakfastOnly);
    expect("schedule" in snap.products.kofta!).toBe(false);
  });

  it("end at the end time: a dish on until 12:00 is gone at 12:00 ([start, end))", () => {
    expect(shown(snap, at("2026-01-10T07:59"))).not.toContain("foul");
    expect(shown(snap, at("2026-01-10T08:00"))).toContain("foul");
    expect(shown(snap, at("2026-01-10T11:59"))).toContain("foul");
    const noon = menuAt(snap, at("2026-01-10T12:00"));
    expect(noon.categories.flatMap((c) => c.productIds)).toEqual(["kofta"]);
    // Search still knows it, so it can say "not available now" instead of "not on the menu".
    expect(noon.unavailable.map((u) => u.id)).toContain("foul");
  });

  it("feed the next boundary, so the guest page refreshes when the dish switches", () => {
    expect(menuAt(snap, at("2026-01-10T09:00")).nextChange).toEqual(at("2026-01-10T12:00"));
    expect(menuAt(snap, at("2026-01-10T12:00")).nextChange).toEqual(at("2026-01-11T08:00"));
    expect(menuAt(snap, at("2026-03-19T20:00")).nextChange).toEqual(at("2026-03-20T00:00"));
  });

  it("support one-time date ranges, and drop a section left with nothing on", () => {
    expect(menuAt(snap, at("2026-03-19T23:59")).categories.map((c) => c.id)).toEqual(["mains"]);
    expect(menuAt(snap, at("2026-03-20T00:00")).categories.map((c) => c.id)).toEqual(["mains", "eid"]);
    expect(shown(snap, at("2026-03-26T23:59"))).toContain("kahk");
    expect(shown(snap, at("2026-03-27T00:00"))).not.toContain("kahk");
  });

  it("are read in the branch's timezone, through daylight saving", () => {
    const dubai = buildSnapshot(input({ branch: { id: "br", slug: "br", name: L("Branch"), timezone: "Asia/Dubai" } }));
    // 09:30 in Cairo is 11:30 in Dubai in January: still breakfast there. 10:00 Cairo is 12:00 Dubai: over.
    expect(shown(dubai, at("2026-01-10T09:30"))).toContain("foul");
    expect(shown(dubai, at("2026-01-10T10:00"))).not.toContain("foul");
    expect(menuAt(dubai, at("2026-01-10T09:30")).nextChange).toEqual(at("2026-01-10T12:00", "Asia/Dubai"));
    // Cairo summer time (UTC+3): 12:00 local is 09:00 UTC, not 10:00.
    expect(menuAt(snap, at("2026-07-01T09:00")).nextChange!.toISOString()).toBe("2026-07-01T09:00:00.000Z");
    expect(shown(snap, new Date("2026-07-01T08:59:00Z"))).toContain("foul");
    expect(shown(snap, new Date("2026-07-01T09:00:00Z"))).not.toContain("foul");
  });

  it("apply inside scheduled menus too", () => {
    const withMenus = buildSnapshot(input({ menus: [{ id: "all", name: L("All day"), priority: 0, fallback: true, schedule: null, categoryIds: ["mains", "eid"] }] }));
    expect(shown(withMenus, at("2026-01-10T09:00"))).toEqual(["foul", "kofta"]);
    expect(shown(withMenus, at("2026-01-10T12:00"))).toEqual(["kofta"]);
  });

  it("are checked before publishing", () => {
    const { problems } = checkSource(input({ products: [dish("foul", { weekly: [{ days: [1], start: "08:00", end: "08:00" }] }), dish("kofta"), dish("kahk")] }));
    expect(problems.join(" ")).toMatch(/Dish "foul": Window 08:00–08:00 is empty/);
  });

  it("hide the dish card on the guest page and mark it on the Order rather than dropping it", () => {
    const page = renderMenu(snap, "en", "qr", at("2026-01-10T12:00"));
    expect(page).not.toContain('data-product-id="foul"');
    expect(page).toContain('data-product-id="kofta"');
    expect(page).toContain(`"nextChange":"${at("2026-01-11T08:00").toISOString()}"`);
    expect(renderMenu(snap, "ar", "qr", at("2026-01-10T09:00"))).toContain('data-product-id="foul"');
    expect([...offNow(snap, at("2026-01-10T12:00"))]).toContain("foul");
    expect([...offNow(snap, at("2026-01-10T09:00"))]).not.toContain("foul");
  });
});

describe("dish hours: dashboard API", () => {
  const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
  let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
  let api: ReturnType<typeof createApi>;
  let store: ReturnType<typeof memoryStore>;
  let owner: ApiCall;
  let brandMgr: ApiCall;
  let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
  const tokens: Record<string, string> = {};
  let productId: string;

  const raw = async (who: string, method: string, path: string, body?: unknown) => {
    const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };

  beforeAll(async () => {
    dbHandle = await createLocalDb();
    const mailer = new MemoryMailer();
    store = memoryStore();
    api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
    const accounts = await seedAccounts(api, dbHandle.db, mailer);
    owner = accounts.owner;
    seed = await seedSeekhMashwy(owner, xlsx);
    const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
    const roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
    const invite = async (email: string, roleKey: string, scopeType: string, scopeId: string) => {
      await owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[roleKey], scopeType, scopeId }] });
      tokens[email] = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
      return client(api, tokens[email]!);
    };
    brandMgr = await invite("brand@local.test", "brand_manager", "brand", seed.brandId);
    await invite("branch@local.test", "branch_manager", "branch", seed.branchA.id);
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    const catalog = await owner<{ products: { id: string }[] }>("GET", `/brands/${seed.brandId}/catalog`);
    productId = live().categories[0]!.productIds[0]!;
    expect(catalog.products.some((p) => p.id === productId)).toBe(true);
  });

  afterAll(async () => {
    await dbHandle?.close().catch(() => {});
  });

  const live = (): MenuSnapshot => store.liveSnapshot(seed.branchA.id)!;

  it("are set on the master catalog by people who can edit it, and validated", async () => {
    expect((await raw("branch@local.test", "PUT", `/products/${productId}/schedule`, { schedule: breakfastOnly })).status).toBe(403);
    expect((await raw("brand@local.test", "PUT", `/products/${productId}/schedule`, { schedule: { weekly: [{ days: [1], start: "08:00", end: "08:00" }] } })).status).toBe(400);
    expect((await raw("brand@local.test", "PUT", `/products/${productId}/schedule`, {})).status).toBe(400);
    await brandMgr("PUT", `/products/${productId}/schedule`, { schedule: breakfastOnly });
    const catalog = await owner<{ products: { id: string; schedule?: Schedule }[] }>("GET", `/brands/${seed.brandId}/catalog`);
    expect(catalog.products.find((p) => p.id === productId)!.schedule).toEqual(breakfastOnly);
  });

  it("show as a pending change and reach guests at the next publish, not before", async () => {
    expect(live().products[productId]!.schedule).toBeUndefined();
    const changes = await owner<{ changes: { text: string; productId?: string }[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.changes.find((c) => c.productId === productId)?.text).toMatch(/hours set or changed/);
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    expect(live().products[productId]!.schedule).toEqual(breakfastOnly);
    expect(renderMenu(live(), "en", "qr", at("2026-01-10T12:00"))).not.toContain(`data-product-id="${productId}"`);
    expect(renderMenu(live(), "en", "qr", at("2026-01-10T11:59"))).toContain(`data-product-id="${productId}"`);
  });

  it("can be cleared, so the dish is always on again", async () => {
    await brandMgr("PUT", `/products/${productId}/schedule`, { schedule: null });
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    expect(live().products[productId]!.schedule).toBeUndefined();
    expect(renderMenu(live(), "en", "qr", at("2026-01-10T12:00"))).toContain(`data-product-id="${productId}"`);
  });
});
