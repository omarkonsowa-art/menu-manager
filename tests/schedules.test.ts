import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { formatMoney, localToInstant, type MenuSnapshot } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { renderMenu } from "../apps/guest/src/render";
import { acceptInvite, client, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail, type ApiCall } from "../scripts/seed";
import { startGuest } from "../scripts/local-env";
import { keys } from "@menu/core";
import { memoryStore } from "./helpers";

/**
 * Scheduled menus and promotions (PRD sections 4 and 5, permissions plan): one scheduling engine,
 * explicit priorities, no stacking, approval before guests see a promotion, and the published menu
 * carrying the struck-through branch price, the offer price and the promotion that set it.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));
const at = (local: string) => localToInstant(local, "Africa/Cairo");
const egp = (minor: number) => formatMoney(minor, "EGP", "en");
const plain = (minor: number) => (minor / 100).toFixed(minor % 100 ? 2 : 0);

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let mailer: MemoryMailer;
let store: ReturnType<typeof memoryStore>;
let accounts: Awaited<ReturnType<typeof seedAccounts>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let roleIds: Record<string, string>;
let tokens: Record<string, string> = {};
let owner: ApiCall;
let brandMgr: ApiCall;
let marketing: ApiCall;
let dishes: { id: string; name: { en: string }; price: number }[];
let catalog: { categories: { id: string; name: { en: string }; productIds: string[] }[] };

type Res = { status: number; body: Record<string, any> };
const raw = async (who: string, method: string, path: string, body?: unknown): Promise<Res> => {
  const res = await api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};

const invite = async (email: string, roleKey: string, scopeType: string, scopeId: string) => {
  await owner("POST", "/team/members", { email, name: email.split("@")[0], grants: [{ roleId: roleIds[roleKey], scopeType, scopeId }] });
  const token = await acceptInvite(api, tokenFromEmail(mailer, email, "invite"), LOCAL_PASSWORD);
  tokens[email] = token;
  return client(api, token);
};

const live = (branchId: string): MenuSnapshot => store.liveSnapshot(branchId)!;
const html = (branchId: string, when: Date) => renderMenu(live(branchId), "en", "qr", when);
const cardOf = (page: string, productId: string) => page.match(new RegExp(`<div role="button" tabindex="0" class="dish[^"]*" data-product-id="${productId}"[\\s\\S]*?(?=<div role="button"|</section>)`))?.[0] ?? "";

beforeAll(async () => {
  dbHandle = await createLocalDb();
  mailer = new MemoryMailer();
  store = memoryStore();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  tokens.owner = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  const roles = await owner<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  roleIds = Object.fromEntries(roles.filter((r) => r.starterKey).map((r) => [r.starterKey!, r.id]));
  brandMgr = await invite("brand@local.test", "brand_manager", "brand", seed.brandId);
  marketing = await invite("marketing@local.test", "marketing", "branch", seed.branchA.id);
  await invite("branch@local.test", "branch_manager", "branch", seed.branchA.id);
  const all = await owner<{ id: string; name: { en: string }; price: number | null; optionGroups: { kind: string }[] }[]>("GET", `/branches/${seed.branchA.id}/products`);
  dishes = all.filter((p) => p.price != null && p.price >= 10000 && !p.optionGroups.some((g) => g.kind === "size")) as typeof dishes;
  catalog = await owner("GET", `/brands/${seed.brandId}/catalog`);
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("promotions", () => {
  let promoId: string;

  it("can't be created by branch managers, or for branches the person doesn't hold", async () => {
    const body = { nameEn: "Lunch deal", kind: "percent_off", value: 10, branchIds: [seed.branchA.id], productIds: [dishes[0]!.id] };
    expect((await raw("branch@local.test", "POST", `/brands/${seed.brandId}/promotions`, body)).status).toBe(403);
    expect((await raw("marketing@local.test", "POST", `/brands/${seed.brandId}/promotions`, { ...body, branchIds: [seed.branchA.id, seed.branchB.id] })).status).toBe(403);
    expect((await raw("marketing@local.test", "POST", `/brands/${seed.brandId}/promotions`, { ...body, allowZeroPrice: true })).status).toBe(403);
    expect((await raw("marketing@local.test", "POST", `/brands/${seed.brandId}/promotions`, { ...body, value: 0 })).status).toBe(400);
  });

  it("need someone else's approval, then show the branch price struck through beside the offer", async () => {
    const dish = dishes[0]!;
    const promo = await marketing<{ id: string }>("POST", `/brands/${seed.brandId}/promotions`, { nameEn: "Lunch deal", nameAr: "عرض الغداء", kind: "percent_off", value: 10, branchIds: [seed.branchA.id], productIds: [dish.id] });
    promoId = promo.id;

    // Nothing reaches guests before a publish.
    expect(live(seed.branchA.id).products[dish.id]!.offers).toBeUndefined();
    const changes = await owner<{ needsApproval: string[]; changes: { text: string }[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.needsApproval).toEqual(["promotion"]);
    expect(changes.changes.map((c) => c.text)).toContain("Promotion Lunch deal added: 10% off, priority 0");

    const blocked = await raw("branch@local.test", "POST", `/branches/${seed.branchA.id}/publish`);
    expect(blocked.status).toBe(409);
    const request = await marketing<{ id: string }>("POST", `/branches/${seed.branchA.id}/approval-requests`, {});
    expect((await raw("marketing@local.test", "POST", `/approval-requests/${request.id}/approve`)).status).toBe(403);
    await brandMgr("POST", `/approval-requests/${request.id}/approve`);
    expect((await raw("branch@local.test", "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(200);

    const snap = live(seed.branchA.id);
    expect(snap.promotions).toEqual([{ id: promo.id, name: { en: "Lunch deal", ar: "عرض الغداء" }, schedule: null }]);
    expect(snap.products[dish.id]!.offers).toEqual([expect.objectContaining({ promotionId: promo.id, base: Math.round(dish.price * 0.9) })]);
    const card = cardOf(html(seed.branchA.id, new Date()), dish.id);
    expect(card).toContain(`data-promotion-id="${promo.id}"`);
    expect(card).toContain(`<s class="was">${egp(dish.price)}</s><span class="now">${egp(Math.round(dish.price * 0.9))}<`);
    // Branch B wasn't targeted.
    expect(live(seed.branchB.id).products[dish.id]!.offers).toBeUndefined();
  });

  it("go back to approval when an approved field is edited", async () => {
    await marketing("PATCH", `/promotions/${promoId}`, { value: 15 });
    const changes = await owner<{ needsApproval: string[]; changes: { text: string }[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.needsApproval).toEqual(["promotion"]);
    expect(changes.changes.map((c) => c.text)).toContain("Promotion Lunch deal changed: 15% off, priority 0");
    expect((await raw("branch@local.test", "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(409);
    await owner("POST", `/branches/${seed.branchA.id}/publish`); // Owners may approve their own (decision D4).
  });

  it("show the new offer price for approval when the price under them changes", async () => {
    const dish = dishes[0]!;
    await owner("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: dish.price + 2000 });
    const changes = await owner<{ categories: string[]; changes: { category: string; text: string }[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    expect(changes.categories).toEqual(["price.branch", "promotion"]);
    const promo = changes.changes.find((c) => c.category === "promotion")! as { text: string; calculated?: boolean; productId?: string };
    // It follows from the price edit, so the dashboard lists it under that edit and doesn't count it twice.
    expect(promo).toMatchObject({ calculated: true, productId: dish.id });
    expect(changes.changes.find((c) => c.category === "price.branch")).not.toHaveProperty("calculated");
    const offer = promo.text;
    expect(offer).toBe(`${dish.name.en}: Lunch deal offer price ${plain(Math.round(dish.price * 0.85))} → ${plain(Math.round((dish.price + 2000) * 0.85))}`);
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
  });

  it("block publishing when two with the same priority can overlap on the same price", async () => {
    const dish = dishes[0]!;
    const clash = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/promotions`, { nameEn: "Clash", kind: "amount_off", value: 500, branchIds: [seed.branchA.id], productIds: [dish.id] });
    const res = await raw("owner", "POST", `/branches/${seed.branchA.id}/publish`);
    expect(res.status).toBe(409);
    expect(res.body.problems[0]).toMatch(/"Lunch deal" and "Clash" have the same priority/);
    // A higher priority happy hour wins while it is on; nothing stacks.
    await owner("PATCH", `/promotions/${clash.id}`, { nameEn: "Happy hour", priority: 5, kind: "fixed_price", value: 5000, schedule: { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "17:00", end: "19:00" }] } });
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    const lunch = Math.round((dish.price + 2000) * 0.85);
    expect(cardOf(html(seed.branchA.id, at("2026-01-10T18:00")), dish.id)).toContain(`data-promotion-id="${clash.id}"`);
    expect(cardOf(html(seed.branchA.id, at("2026-01-10T18:00")), dish.id)).toContain("EGP 50<");
    expect(cardOf(html(seed.branchA.id, at("2026-01-10T19:00")), dish.id)).toContain(`${egp(lunch)}<`);
    expect(cardOf(html(seed.branchA.id, at("2026-01-10T19:00")), dish.id)).toContain(`data-promotion-id="${promoId}"`);
  });

  it("that can make a dish free need an Owner to approve", async () => {
    const dish = dishes[1]!;
    const free = await owner<{ id: string }>("POST", `/brands/${seed.brandId}/promotions`, { nameEn: "Free dessert", kind: "fixed_price", value: 0, allowZeroPrice: true, priority: 9, branchIds: [seed.branchB.id], productIds: [dish.id] });
    expect((await raw("brand@local.test", "PATCH", `/promotions/${free.id}`, { priority: 8 })).body.error).toMatch(/promotion.zero_price/);
    const changes = await owner<{ needsApproval: string[] }>("GET", `/branches/${seed.branchB.id}/changes`);
    expect(changes.needsApproval).toEqual(["promotion", "promotion.zero_price"]);
    const request = await owner<{ id: string }>("POST", `/branches/${seed.branchB.id}/approval-requests`, {});
    const refused = await raw("brand@local.test", "POST", `/approval-requests/${request.id}/approve`);
    expect(refused.status).toBe(403);
    expect(refused.body.error).toMatch(/Only an Owner/);
    await owner("POST", `/branches/${seed.branchB.id}/publish`);
    expect(cardOf(html(seed.branchB.id, new Date()), dish.id)).toContain("EGP 0<");
  });

  it("leave the menu when ended, at the next publish", async () => {
    await marketing("POST", `/promotions/${promoId}/archive`);
    await owner("POST", `/branches/${seed.branchA.id}/publish`);
    expect(live(seed.branchA.id).promotions!.map((p) => p.id)).not.toContain(promoId);
  });
});

describe("scheduled menus", () => {
  let breakfastCat: { id: string; productIds: string[] };

  it("need a fallback, then show the menu that is on in branch time", async () => {
    breakfastCat = catalog.categories[0]!;
    const rest = catalog.categories.slice(1).map((c) => c.id);
    const breakfast = await brandMgr<{ id: string }>("POST", `/brands/${seed.brandId}/menus`, { nameEn: "Breakfast", nameAr: "الإفطار", categoryIds: [breakfastCat.id] });
    const allDay = await brandMgr<{ id: string }>("POST", `/brands/${seed.brandId}/menus`, { nameEn: "All day", nameAr: "طوال اليوم", categoryIds: rest });
    expect((await raw("branch@local.test", "PUT", `/branches/${seed.branchA.id}/menus/${breakfast.id}`, {})).status).toBe(403);
    expect((await raw("brand@local.test", "PUT", `/branches/${seed.branchA.id}/menus/${breakfast.id}`, { schedule: { weekly: [{ days: [1], start: "08:00", end: "08:00" }] } })).status).toBe(400);
    await brandMgr("PUT", `/branches/${seed.branchA.id}/menus/${breakfast.id}`, { priority: 10, schedule: { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "12:00" }] } });

    const noFallback = await raw("brand@local.test", "POST", `/branches/${seed.branchA.id}/publish`);
    expect(noFallback.status).toBe(409);
    expect(noFallback.body.problems[0]).toMatch(/no fallback menu/);

    await brandMgr("PUT", `/branches/${seed.branchA.id}/menus/${allDay.id}`, { fallback: true });
    expect((await raw("brand@local.test", "POST", `/branches/${seed.branchA.id}/publish`)).status).toBe(200);

    const morning = html(seed.branchA.id, at("2026-01-10T09:00"));
    expect([...morning.matchAll(/<section id="([^"]+)"/g)].map((m) => m[1])).toEqual([breakfastCat.id]);
    expect(morning).toContain('<div class="menus" aria-live="polite">Breakfast</div>');
    expect(morning).toContain(`"nextChange":"${at("2026-01-10T12:00").toISOString()}"`);
    const noon = html(seed.branchA.id, at("2026-01-10T12:00"));
    expect([...noon.matchAll(/<section id="([^"]+)"/g)].map((m) => m[1])).toEqual(rest.filter((id) => live(seed.branchA.id).categories.some((c) => c.id === id)));
  });

  it("can be previewed at any time before publishing", async () => {
    const preview = await owner<{ view: { categories: { id: string }[]; menus: { id: string }[] } }>("GET", `/branches/${seed.branchA.id}/preview?at=${encodeURIComponent(at("2026-01-11T08:30").toISOString())}`);
    expect(preview.view.categories.map((c) => c.id)).toEqual([breakfastCat.id]);
  });

  it("follow the branch timezone", async () => {
    expect((await raw("brand@local.test", "PATCH", `/branches/${seed.branchA.id}`, { timezone: "Mars/Olympus" })).status).toBe(400);
    await brandMgr("PATCH", `/branches/${seed.branchA.id}`, { timezone: "Asia/Dubai" });
    await brandMgr("POST", `/branches/${seed.branchA.id}/publish`);
    // 09:00 in Cairo is 11:00 in Dubai (winter): breakfast is still on there; 10:30 Cairo is 12:30 Dubai, so it has ended.
    expect(html(seed.branchA.id, at("2026-01-10T09:00"))).toContain(`<section id="${breakfastCat.id}"`);
    expect(html(seed.branchA.id, at("2026-01-10T10:30"))).not.toContain(`<section id="${breakfastCat.id}"`);
    await brandMgr("PATCH", `/branches/${seed.branchA.id}`, { timezone: "Africa/Cairo" });
  });
});

describe("guest worker", () => {
  it("evaluates schedules in the Workers runtime and caches no longer than the next switch", async () => {
    const guest = await startGuest();
    try {
      const snap = live(seed.branchA.id);
      const key = keys.snapshot(seed.branchA.id, snap.publicationId);
      await guest.store.r2.put(key, JSON.stringify(snap));
      await guest.store.kv.put(keys.live(seed.branchA.id), key);
      await guest.store.kv.put(keys.qr("sched"), seed.branchA.id);
      const res = await fetch(`${guest.url}/m/sched?lang=en`);
      expect(res.status).toBe(200);
      const page = await res.text();
      const schedule = JSON.parse(page.match(/<script type="application\/json" id="menu-schedule">(.*?)<\/script>/)![1]!);
      expect(schedule.menuIds).toHaveLength(1);
      const secondsLeft = (Date.parse(schedule.nextChange) - Date.now()) / 1000;
      expect(secondsLeft).toBeGreaterThan(0);
      const maxAge = Number(res.headers.get("cache-control")!.match(/s-maxage=(\d+)/)![1]);
      expect(maxAge).toBeLessThanOrEqual(Math.min(60, Math.ceil(secondsLeft)));
    } finally {
      await guest.mf.dispose();
    }
  });
});

describe("audit", () => {
  it("records promotion and menu edits against the brand", async () => {
    const rows = await owner<{ entity: string; action: string; brandId: string | null; branchId: string | null }[]>("GET", "/audit?entity=promotion");
    expect(rows.length).toBeGreaterThan(3);
    expect(rows.every((r) => r.brandId === seed.brandId)).toBe(true);
    const menus = await owner<{ branchId: string | null }[]>("GET", "/audit?entity=branch_menu");
    expect(menus.every((r) => r.branchId === seed.branchA.id)).toBe(true);
  });
});
