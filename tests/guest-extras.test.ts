import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import type { MenuSnapshot } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { renderMenu } from "../apps/guest/src/render";
import { bundleClient } from "../apps/guest/build";
import { startGuest } from "../scripts/local-env";
import { acceptInvite, LOCAL_PASSWORD, seedAccounts, seedSeekhMashwy, tokenFromEmail } from "../scripts/seed";

/**
 * Guest menu extras (PRD sections 4 and 6): search and the Order list as merchant toggles, a
 * branded "nothing available right now" state with the branch's contact, the brand QR code with an
 * optional branch picker, and local favorites. Served by the real guest worker.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let guest: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
const tokens: Record<string, string> = {};

const raw = (who: string, method: string, path: string, body?: unknown) =>
  api.request(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${tokens[who]}` }, body: body === undefined ? undefined : JSON.stringify(body) });
const fetchGuest = (path: string, headers: Record<string, string> = { "accept-language": "en" }) => guest.mf.dispatchFetch(`http://menu.local${path}`, { headers, redirect: "manual" });
const html = async (path: string) => (await fetchGuest(path)).text();
const liveSnapshot = async (token: string) => (await (await fetchGuest(`/m/${token}/menu.json`)).json()) as MenuSnapshot;

beforeAll(async () => {
  guest = await startGuest();
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  tokens.owner = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
  const roles = await seed.call<{ id: string; starterKey: string | null }[]>("GET", "/team/roles");
  const roleId = roles.find((r) => r.starterKey === "branch_manager")!.id;
  await seed.call("POST", "/team/members", { email: "branch@local.test", name: "branch", grants: [{ roleId, scopeType: "branch", scopeId: seed.branchA.id }] });
  tokens.branch = await acceptInvite(api, tokenFromEmail(mailer, "branch@local.test", "invite"), LOCAL_PASSWORD);
});

afterAll(async () => {
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

describe("search and Order list toggles", () => {
  it("are on by default", async () => {
    const page = await html(`/m/${seed.branchA.qrToken}`);
    expect(page).toMatch(/<html lang="en" dir="ltr">/);
    expect(page).toContain('id="q"');
  });

  it("switch off with the brand design and reach guests with a design release", async () => {
    const d = await seed.call<{ revision: number }>("GET", `/brands/${seed.brandId}/design`);
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { features: { search: "no" } } })).status).toBe(400);
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { features: { badges: false } } })).status).toBe(400);
    const saved = await seed.call<{ revision: number; design: { branding: { features: unknown } } }>("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { features: { search: false } } });
    expect(saved.design.branding.features).toEqual({ search: false });
    // Still a draft: guests see nothing yet.
    expect(await html(`/m/${seed.branchA.qrToken}`)).toMatch(/<html lang="en" dir="ltr">/);

    await seed.call("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    let page = await html(`/m/${seed.branchA.qrToken}`);
    expect(page).toMatch(/<html lang="en" dir="ltr" class="no-search">/);
    // The markup stays (the script expects it); the page hides it. Dish cards are unchanged.
    expect(page).toContain('id="q"');
    expect(page).toContain("data-product-id=");

    const again = await seed.call<{ revision: number }>("PATCH", `/brands/${seed.brandId}/design`, { revision: saved.revision, branding: { features: { search: true, order: false } } });
    expect(again.revision).toBe(saved.revision + 1);
    await seed.call("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    page = await html(`/m/${seed.branchA.qrToken}`);
    expect(page).toMatch(/<html lang="en" dir="ltr" class="no-order">/);
    expect(page).toContain('id="menu-meta"');

    const back = await seed.call<{ revision: number }>("GET", `/brands/${seed.brandId}/design`);
    await seed.call("PATCH", `/brands/${seed.brandId}/design`, { revision: back.revision, branding: { features: { order: true } } });
    await seed.call("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    expect(await html(`/m/${seed.branchA.qrToken}`)).toMatch(/<html lang="en" dir="ltr">/);
  });

  it("also switch off favorites, diet filters and the language switch, each named in the publish summary", async () => {
    const d = await seed.call<{ revision: number }>("GET", `/brands/${seed.brandId}/design`);
    await seed.call("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { features: { favorites: false, diets: false, language: false } } });
    const state = await seed.call<{ changes: string[] }>("GET", `/brands/${seed.brandId}/design`);
    expect(state.changes).toContain("Guest features: favorites off, diet filters off, language switch off");
    await seed.call("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    expect(await html(`/m/${seed.branchA.qrToken}`)).toMatch(/<html lang="en" dir="ltr" class="no-favs no-diets no-lang">/);
    const back = await seed.call<{ revision: number }>("GET", `/brands/${seed.brandId}/design`);
    await seed.call("PATCH", `/brands/${seed.brandId}/design`, { revision: back.revision, branding: { features: { favorites: true, diets: true, language: true } } });
    await seed.call("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    expect(await html(`/m/${seed.branchA.qrToken}`)).toMatch(/<html lang="en" dir="ltr">/);
  });

  it("give every guest one set language while the switch is off", async () => {
    const d = await seed.call<{ revision: number }>("GET", `/brands/${seed.brandId}/design`);
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { menuLanguage: "fr" } })).status).toBe(400);
    await seed.call("PATCH", `/brands/${seed.brandId}/design`, { revision: d.revision, branding: { features: { language: false }, menuLanguage: "ar" } });
    const state = await seed.call<{ changes: string[] }>("GET", `/brands/${seed.brandId}/design`);
    expect(state.changes).toContain("Menu language set to Arabic");
    await seed.call("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    // An English phone, an English cookie and ?lang=en all get the Arabic menu.
    expect(await html(`/m/${seed.branchA.qrToken}`)).toMatch(/<html lang="ar" dir="rtl" class="no-lang">/);
    expect(await (await fetchGuest(`/m/${seed.branchA.qrToken}?lang=en`, { "accept-language": "en", cookie: "menu_lang=en" })).text()).toMatch(/<html lang="ar" dir="rtl"/);
    // Switched back on, the set language no longer applies and guests choose again.
    const back = await seed.call<{ revision: number }>("GET", `/brands/${seed.brandId}/design`);
    await seed.call("PATCH", `/brands/${seed.brandId}/design`, { revision: back.revision, branding: { features: { language: true } } });
    await seed.call("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
    expect(await html(`/m/${seed.branchA.qrToken}`)).toMatch(/<html lang="en" dir="ltr">/);
    const last = await seed.call<{ revision: number }>("GET", `/brands/${seed.brandId}/design`);
    await seed.call("PATCH", `/brands/${seed.brandId}/design`, { revision: last.revision, branding: { menuLanguage: null } });
    await seed.call("POST", `/brands/${seed.brandId}/design/release`, { branchIds: [seed.branchA.id] });
  });
});

describe("nothing available right now", () => {
  it("checks branch contact numbers, and only branch managers set them", async () => {
    expect((await raw("owner", "PATCH", `/branches/${seed.branchB.id}`, { phone: "call us" })).status).toBe(400);
    expect((await raw("branch", "PATCH", `/branches/${seed.branchB.id}`, { phone: "+20 100 000 0000" })).status).toBe(403);
    const r = await raw("owner", "PATCH", `/branches/${seed.branchB.id}`, { phone: "+20 2 2345 6789", whatsapp: "+20 100 123 4567" });
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ phone: "+20 2 2345 6789", whatsapp: "+20 100 123 4567" });
    // Contact reaches guests with the next publish.
    expect((await liveSnapshot(seed.branchB.qrToken)).branch.contact).toBeUndefined();
    await seed.call("POST", `/branches/${seed.branchB.id}/publish`);
    expect((await liveSnapshot(seed.branchB.qrToken)).branch.contact).toEqual({ phone: "+20 2 2345 6789", whatsapp: "+20 100 123 4567" });
  });

  it("shows a branded note with the branch's phone and WhatsApp instead of a blank page", async () => {
    const snap = await liveSnapshot(seed.branchB.qrToken);
    const empty: MenuSnapshot = { ...snap, categories: [], products: {} };
    const en = renderMenu(empty, "en", seed.branchB.qrToken);
    expect(en).toContain('<div class="closed" id="closed">');
    expect(en).toContain("Nothing is available right now");
    expect(en).toContain('href="tel:+20223456789"');
    expect(en).toContain('href="https://wa.me/201001234567"');
    expect(en).toContain('id="menu-meta"');
    const ar = renderMenu(empty, "ar", seed.branchB.qrToken);
    expect(ar).toContain("لا توجد أطباق متاحة الآن");
    expect(ar).toContain("واتساب");
    // A normal menu never shows it.
    expect(renderMenu(snap, "en", seed.branchB.qrToken)).not.toContain('class="closed"');
  });

  it("falls back to the brand's phone from the design, and says when a scheduled menu is back", async () => {
    const snap = await liveSnapshot(seed.branchA.qrToken);
    const design = snap.brand.design!;
    const withBrandPhone: MenuSnapshot = { ...snap, branch: { ...snap.branch, contact: undefined }, brand: { ...snap.brand, design: { ...design, branding: { ...design.branding, social: { phone: "+20 3 555 1234" } } } } };
    // Breakfast from 08:00 Cairo time; nothing else on before then.
    const cat = snap.categories[0]!;
    const scheduled: MenuSnapshot = {
      ...withBrandPhone,
      categories: [cat],
      menus: [
        { id: "mnu_breakfast", name: { en: "Breakfast", ar: "فطور" }, priority: 1, fallback: false, schedule: { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "12:00" }] }, categoryIds: [cat.id] },
        { id: "mnu_fallback", name: { en: "Closed", ar: "مغلق" }, priority: 0, fallback: true, schedule: null, categoryIds: [] },
      ],
    } as MenuSnapshot;
    const page = renderMenu(scheduled, "en", seed.branchA.qrToken, new Date("2026-10-02T03:00:00Z"));
    expect(page).toContain("Nothing is available right now");
    expect(page).toContain("The menu is back at 8:00.");
    expect(page).toContain('href="tel:+2035551234"');
    expect(page).not.toContain("wa.me");
  });
});

describe("brand QR code with a branch picker", () => {
  let url = "";
  const pickerPath = () => new URL(url).pathname;

  it("is off by default, and only people who manage QR codes for the brand switch it on", async () => {
    expect(await seed.call("GET", `/brands/${seed.brandId}/picker`)).toEqual({ enabled: false, url: null, branches: [] });
    expect((await raw("owner", "GET", `/brands/${seed.brandId}/picker/code.svg`)).status).toBe(404);
    expect((await raw("branch", "PATCH", `/brands/${seed.brandId}/picker`, { enabled: true })).status).toBe(403);
    expect((await raw("owner", "PATCH", `/brands/${seed.brandId}/picker`, { enabled: "yes" })).status).toBe(400);
    const on = await seed.call<{ enabled: boolean; url: string; branches: { name: { en: string } }[] }>("PATCH", `/brands/${seed.brandId}/picker`, { enabled: true });
    expect(on.enabled).toBe(true);
    expect(on.url).toMatch(/^http:\/\/menu\.local\/b\/[A-Za-z0-9_-]+$/);
    expect(on.branches.map((b) => b.name.en)).toEqual(["Test Branch A", "Test Branch B"]);
    url = on.url;
    const svg = await raw("owner", "GET", `/brands/${seed.brandId}/picker/code.svg`);
    expect(svg.status).toBe(200);
    expect(svg.headers.get("content-type")).toContain("image/svg+xml");
  });

  it("opens a page where guests choose a branch, each linking to that branch's own QR link", async () => {
    const res = await fetchGuest(pickerPath());
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain("Choose your branch");
    expect(page).toContain(`<a class="pick" href="/m/${seed.branchA.qrToken}?lang=en">Test Branch A</a>`);
    expect(page).toContain(`href="/m/${seed.branchB.qrToken}?lang=en"`);
    const ar = await (await fetchGuest(pickerPath(), { "accept-language": "ar" })).text();
    expect(ar).toContain('dir="rtl"');
    expect(ar).toContain("اختر الفرع");
    expect(ar).toContain("الفرع التجريبي أ");
  });

  it("never sits in front of branch QR links", async () => {
    const res = await fetchGuest(`/m/${seed.branchA.qrToken}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Test Branch A");
  });

  it("follows renames and codes being switched off, and goes straight to the menu when one branch is left", async () => {
    await seed.call("PATCH", `/branches/${seed.branchB.id}`, { nameEn: "Test Branch B (Zamalek)" });
    expect(await html(pickerPath())).toContain("Test Branch B (Zamalek)");

    const codes = await seed.call<{ token: string; table: string | null }[]>("GET", `/branches/${seed.branchB.id}/qr`);
    const door = codes.find((q) => q.table === null)!;
    await seed.call("PATCH", `/qr/${door.token}`, { active: false });
    const res = await fetchGuest(pickerPath());
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/m/${seed.branchA.qrToken}`);
    await seed.call("PATCH", `/qr/${door.token}`, { active: true });
    expect((await fetchGuest(pickerPath())).status).toBe(200);
  });

  it("switched off, the brand link shows not-found; switched back on, the same printed link works again", async () => {
    await seed.call("PATCH", `/brands/${seed.brandId}/picker`, { enabled: false });
    expect((await fetchGuest(pickerPath())).status).toBe(404);
    const again = await seed.call<{ url: string }>("PATCH", `/brands/${seed.brandId}/picker`, { enabled: true });
    expect(again.url).toBe(url);
    expect((await fetchGuest(pickerPath())).status).toBe(200);
    expect((await fetchGuest("/b/doesnotexist")).status).toBe(404);
  });
});

describe("multi-brand QR code", () => {
  let url = "";
  let other: { id: string; qrToken: string };
  const placePath = () => new URL(url).pathname;

  beforeAll(async () => {
    const brand = await seed.call<{ id: string }>("POST", "/brands", { slug: "malakite", nameEn: "Malakite", nameAr: "ملكيت" });
    other = await seed.call<{ id: string; qrToken: string }>("POST", `/brands/${brand.id}/branches`, { slug: "mall", nameEn: "Mall", nameAr: "المول" });
    await seed.call("POST", `/branches/${other.id}/publish`);
  });

  it("is made by people who manage QR codes for every branch it lists, one branch per brand", async () => {
    expect(await seed.call("GET", "/places")).toEqual([]);
    expect((await raw("branch", "POST", "/places", { branchIds: [seed.branchA.id, other.id] })).status).toBe(403);
    expect((await raw("owner", "POST", "/places", { branchIds: [seed.branchA.id] })).status).toBe(400);
    expect((await raw("owner", "POST", "/places", { branchIds: [seed.branchA.id, seed.branchB.id] })).status).toBe(400);
    expect((await raw("owner", "POST", "/places", { branchIds: [seed.branchA.id, "brn_nope"] })).status).toBe(404);
    const made = await seed.call<{ url: string; label: string; active: boolean; branches: { brand: { en: string }; hiddenBecause: string | null }[] }>("POST", "/places", { label: "Food court", branchIds: [seed.branchA.id, other.id] });
    expect(made.url).toMatch(/^http:\/\/menu\.local\/p\/[A-Za-z0-9_-]+$/);
    expect(made.branches.map((b) => b.brand.en)).toEqual(["Seekh Mashwy", "Malakite"]);
    expect(made.branches.map((b) => b.hiddenBecause)).toEqual([null, null]);
    url = made.url;
    // A brand whose branch menu was never published is left off the guest page, and the dashboard says so.
    const later = await seed.call<{ id: string }>("POST", "/brands", { slug: "lebanero", nameEn: "Lebanero", nameAr: "ليبانيرو" });
    const unpublished = await seed.call<{ id: string }>("POST", `/brands/${later.id}/branches`, { slug: "hub", nameEn: "Hub", nameAr: "الهب" });
    const second = await seed.call<{ token: string; branches: { hiddenBecause: string | null }[] }>("POST", "/places", { branchIds: [seed.branchA.id, unpublished.id] });
    expect(second.branches.map((b) => b.hiddenBecause)).toEqual([null, "not-published"]);
    await seed.call("PATCH", `/places/${second.token}`, { active: false });
    // Someone who doesn't reach every branch on it doesn't see it.
    expect(await (await raw("branch", "GET", "/places")).json()).toEqual([]);
    const svg = await raw("owner", "GET", `/places${placePath().slice(2)}/code.svg`);
    expect(svg.status).toBe(200);
    expect(svg.headers.get("content-type")).toContain("image/svg+xml");
  });

  it("opens a page where guests choose a brand, each linking to that brand's branch menu", async () => {
    const res = await fetchGuest(placePath());
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain("Choose a restaurant");
    expect(page).toContain(`href="/m/${seed.branchA.qrToken}?lang=en"`);
    expect(page).toContain(`href="/m/${other.qrToken}?lang=en"`);
    expect(page.indexOf("Seekh Mashwy")).toBeLessThan(page.indexOf("Malakite"));
    const ar = await (await fetchGuest(placePath(), { "accept-language": "ar" })).text();
    expect(ar).toContain('dir="rtl"');
    expect(ar).toContain("اختر المطعم");
    expect(ar).toContain("ملكيت");
    // Branch codes still open their own menu.
    expect(await html(`/m/${other.qrToken}`)).toContain("Malakite");
  });

  it("goes straight to the menu when only one brand is open, and switches off and back on with the same link", async () => {
    await seed.call("PATCH", `/qr/${other.qrToken}`, { active: false });
    // The dashboard says why a brand is missing from the guest page.
    const [listed] = await seed.call<{ branches: { id: string; hiddenBecause: string | null }[] }[]>("GET", "/places");
    expect(listed!.branches.map((b) => [b.id, b.hiddenBecause])).toEqual([
      [seed.branchA.id, null],
      [other.id, "no-branch-code"],
    ]);
    let res = await fetchGuest(placePath());
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`/m/${seed.branchA.qrToken}`);
    await seed.call("PATCH", `/qr/${other.qrToken}`, { active: true });
    expect((await fetchGuest(placePath())).status).toBe(200);

    const token = placePath().split("/")[2]!;
    await seed.call("PATCH", `/places/${token}`, { active: false });
    expect((await fetchGuest(placePath())).status).toBe(404);
    const back = await seed.call<{ url: string }>("PATCH", `/places/${token}`, { active: true });
    expect(back.url).toBe(url);
    res = await fetchGuest(placePath());
    expect(res.status).toBe(200);
    expect((await fetchGuest("/p/doesnotexist")).status).toBe(404);
  });
});

describe("favorites", () => {
  it("are kept on the phone per brand, apart from the Order list", async () => {
    const js = await bundleClient();
    expect(js).toContain("menu-fav:");
    expect(js).toContain("Clearing browser data removes them");
    expect(js).toContain("menu-order:");
  });
});
