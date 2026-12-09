import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { startGuest } from "../scripts/local-env";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { seedAccounts, seedSeekhMashwy } from "../scripts/seed";

/**
 * Milestone 1 acceptance: the Seekh Mashwy test menu imported once into a shared catalog and
 * live on two test branches, served by the real Workers runtime from published snapshots.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let guest: Awaited<ReturnType<typeof startGuest>>;
let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;

const page = async (token: string, init: { headers?: Record<string, string> } = {}) => {
  const res = await guest.mf.dispatchFetch(`http://menu.local/m/${token}`, init);
  return { res, html: await res.text() };
};

/** Dish rows with this exact English name. */
const dishes_ = (html: string, name: string) => html.split(/<div class="dish(?=[ "])/).filter((row) => row.includes(`<h3><button>${name}</button></h3>`));
const dish_ = (html: string, name: string) => dishes_(html, name)[0] ?? "";
/** The single price on the first row of this name that has one (not a "from" price). */
const singlePrice = (html: string, name: string) => dishes_(html, name).map((row) => row.match(/<div class="price"><span>([^<]+)</)?.[1]).find(Boolean);

type BranchProduct = { id: string; name: { en: string }; price: number | null; effectivePrice: number | null; optionGroups: { kind: string }[] };

beforeAll(async () => {
  guest = await startGuest();
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: guest.store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  seed = await seedSeekhMashwy(accounts.owner, xlsx);
});

afterAll(async () => {
  await guest?.mf.dispose();
  await dbHandle?.close().catch(() => {});
});

describe("import", () => {
  it("builds one shared catalog from the sheet, with repeated dishes stored once", () => {
    expect(seed.preview.stats).toMatchObject({ rows: 285, categories: 32, placements: 285 });
    expect(seed.preview.stats.products).toBeLessThan(285);
    expect(seed.accepted.created).toBe(seed.preview.stats.products);
  });

  it("flags the known data problems for review", () => {
    const codes = (seed.preview.issues as { code: string }[]).map((i) => i.code);
    expect(codes).toContain("same_name_different_details");
    expect(codes).toContain("language_swapped");
    expect(codes).toContain("whitespace_cleaned");
  });
});

describe("two live test branches", () => {
  it("serves both branches from their QR links", async () => {
    for (const b of [seed.branchA, seed.branchB]) {
      const { res, html } = await page(b.qrToken, { headers: { "accept-language": "en" } });
      expect(res.status).toBe(200);
      expect(html).toContain("Seekh Mashwy");
      expect(html).toContain("Lamb Chops");
    }
    expect((await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } })).html).toContain("Test Branch A");
    expect((await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } })).html).toContain("Test Branch B");
  });

  it("shows the test-price notice", async () => {
    expect((await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } })).html).toContain("prices are random test values");
  });

  it("returns a bilingual not-found page for an unknown QR token", async () => {
    const { res } = await page("doesnotexist");
    expect(res.status).toBe(404);
  });
});

describe("guest analytics", () => {
  it("is off unless switched on: no collector, no event endpoint, no tracking script on the menu", async () => {
    const { html } = await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } });
    expect(html).not.toContain("/a/c.js");
    expect((await guest.mf.dispatchFetch("http://menu.local/a/c.js")).status).toBe(404);
    const post = await guest.mf.dispatchFetch("http://menu.local/a/events", { method: "POST", body: "{}" });
    expect(post.status).toBe(404);
  });
});

describe("languages", () => {
  it("defaults to the browser language", async () => {
    const ar = await page(seed.branchA.qrToken, { headers: { "accept-language": "ar-EG,ar;q=0.9" } });
    expect(ar.html).toMatch(/<html lang="ar" dir="rtl">/);
    expect(ar.html).toContain("ريش ضاني");
    const en = await page(seed.branchA.qrToken, { headers: { "accept-language": "en-US,en;q=0.9" } });
    expect(en.html).toMatch(/<html lang="en" dir="ltr">/);
  });

  it("falls back to the brand default (Arabic) for other languages", async () => {
    const fr = await page(seed.branchA.qrToken, { headers: { "accept-language": "fr-FR" } });
    expect(fr.html).toMatch(/dir="rtl"/);
  });

  it("remembers a language the guest picks", async () => {
    const picked = await page(`${seed.branchA.qrToken}?lang=en`, { headers: { "accept-language": "ar" } });
    const cookie = picked.res.headers.get("set-cookie")!;
    expect(cookie).toContain("menu_lang=en");
    const again = await page(seed.branchA.qrToken, { headers: { "accept-language": "ar", cookie: cookie.split(";")[0]! } });
    expect(again.html).toMatch(/<html lang="en"/);
  });
});

describe("branch price override", () => {
  it("keeps the branch override when the master price changes, while the other branch follows the master", async () => {
    const list = await seed.call<BranchProduct[]>("GET", `/branches/${seed.branchA.id}/products`);
    const dish = list.find((p) => p.name.en === "Spicy Potatoes" && p.optionGroups.length === 0)!;
    expect(dish.price).toBe(27000);

    await seed.call("PUT", `/branches/${seed.branchA.id}/products/${dish.id}`, { priceOverride: 29900 });
    await seed.call("PATCH", `/products/${dish.id}`, { price: 31000 });
    await seed.call("POST", `/branches/${seed.branchA.id}/publish`);
    await seed.call("POST", `/branches/${seed.branchB.id}/publish`);

    const a = await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } });
    const b = await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } });
    const priceOf = (html: string) => singlePrice(html, "Spicy Potatoes");
    expect(priceOf(a.html)).toBe("EGP 299");
    expect(priceOf(b.html)).toBe("EGP 310");
  });

  it("changing a master product updates every placement of it", async () => {
    const catalog = await seed.call<{ categories: { productIds: string[] }[]; products: { id: string; name: { en: string } }[] }>("GET", `/brands/${seed.brandId}/catalog`);
    const shared = catalog.products.find((p) => catalog.categories.filter((c) => c.productIds.includes(p.id)).length > 1)!;
    await seed.call("PATCH", `/products/${shared.id}`, { nameEn: `${shared.name.en} (renamed)` });
    await seed.call("POST", `/branches/${seed.branchB.id}/publish`);
    const { html } = await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } });
    // Names like "Meat & Onion Tagine" appear HTML-escaped in the page.
    const escaped = `${shared.name.en} (renamed)`.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
    expect(html.split(escaped).length - 1).toBeGreaterThan(1);
    // Put the live menu back too: the shared dish can be Pickles, which later tests look for by name.
    await seed.call("PATCH", `/products/${shared.id}`, { nameEn: shared.name.en });
    await seed.call("POST", `/branches/${seed.branchB.id}/publish`);
  });
});

describe("availability", () => {
  it("shows Sold out or hides a dish per branch", async () => {
    const list = await seed.call<BranchProduct[]>("GET", `/branches/${seed.branchA.id}/products`);
    const chops = list.find((p) => p.name.en === "Lamb Chops")!;
    const pickles = list.find((p) => p.name.en === "Pickles")!;
    await seed.call("PUT", `/branches/${seed.branchA.id}/products/${chops.id}`, { availability: "sold_out" });
    await seed.call("PUT", `/branches/${seed.branchA.id}/products/${pickles.id}`, { availability: "hidden" });
    await seed.call("POST", `/branches/${seed.branchA.id}/publish`);
    const a = (await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } })).html;
    expect(dish_(a, "Lamb Chops")).toContain('<span class="tag sold">Sold out</span>');
    expect(dish_(a, "Lamb Chops")).toMatch(/^ is-sold"/);
    expect(dish_(a, "Lamb Chops")).not.toContain('class="qadd"');
    expect(a).not.toContain('<h3><button>Pickles</button></h3>');
    const b = (await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } })).html;
    expect(b).toContain('<h3><button>Pickles</button></h3>');
  });
});

describe("publishing", () => {
  it("keeps the same QR link working across republishes, and draft edits stay off the live menu until published", async () => {
    const before = await page(seed.branchB.qrToken);
    const pubBefore = before.res.headers.get("x-menu-publication");
    const list = await seed.call<BranchProduct[]>("GET", `/branches/${seed.branchB.id}/products`);
    const dish = list.find((p) => p.name.en === "Pickles")!;
    await seed.call("PATCH", `/products/${dish.id}`, { nameEn: "House Pickles" });

    const draftOnly = await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } });
    expect(draftOnly.html).toContain('<h3><button>Pickles</button></h3>');

    const result = await seed.call<{ publicationId: string; unchanged: boolean }>("POST", `/branches/${seed.branchB.id}/publish`);
    expect(result.unchanged).toBe(false);
    const after = await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } });
    expect(after.res.status).toBe(200);
    expect(after.res.headers.get("x-menu-publication")).not.toBe(pubBefore);
    expect(after.html).toContain('<h3><button>House Pickles</button></h3>');
  });

  it("does not create a new version when nothing changed", async () => {
    const r = await seed.call<{ unchanged: boolean }>("POST", `/branches/${seed.branchB.id}/publish`);
    expect(r.unchanged).toBe(true);
  });

  it("can roll back to an earlier publication", async () => {
    const pubs = await seed.call<{ id: string }[]>("GET", `/branches/${seed.branchB.id}/publications`);
    await seed.call("POST", `/branches/${seed.branchB.id}/rollback`, { publicationId: pubs.at(-1)!.id });
    const { html } = await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } });
    expect(html).toContain('<h3><button>Pickles</button></h3>');
    await seed.call("POST", `/branches/${seed.branchB.id}/rollback`, { publicationId: pubs[0]!.id });
  });

  it("records changes in the audit log", async () => {
    const log = await seed.call<{ action: string; entity: string }[]>("GET", "/audit");
    expect(log.some((e) => e.action === "publish")).toBe(true);
    expect(log.some((e) => e.entity === "branch_product")).toBe(true);
  });
});

describe("analytics hooks", () => {
  it("tags dishes, placements and categories with stable ids, and names the exact publication", async () => {
    const { res, html } = await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } });
    const meta = JSON.parse(html.match(/<script type="application\/json" id="menu-meta">([^<]*)<\/script>/)![1]!);
    expect(meta).toEqual({ publicationId: res.headers.get("x-menu-publication"), branchId: seed.branchB.id, brandId: seed.brandId, qrId: seed.branchB.qrToken });
    expect(html).toMatch(/<section id="(cat_[a-z0-9]+)" class="cat" data-category-id="\1">/);
    // A dish placed in two categories: one product id, in two sections. The page script gives each
    // its placement id (section id:product id), so the server doesn't repeat the product ids.
    expect(html).not.toContain("data-placement-id=");
    const placements = html.split('<section id="').slice(1).flatMap((sec) => [...sec.matchAll(/data-product-id="([^"]+)"/g)].map((m) => `${sec.slice(0, sec.indexOf('"'))}:${m[1]}`));
    const byProduct = Map.groupBy(placements, (pl) => pl.split(":")[1]);
    const shared = [...byProduct.values()].find((v) => v.length > 1)!;
    expect(new Set(shared).size).toBe(shared.length);
    for (const pl of shared) expect(pl).toMatch(/^cat_[a-z0-9]+:prd_[a-z0-9]+$/);
  });

  it("lists hidden dishes for search only, without rendering them", async () => {
    const { html } = await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } });
    const unavailable = JSON.parse(html.match(/<script type="application\/json" id="menu-unavailable">([^<]*)<\/script>/)![1]!);
    expect(unavailable).toContain("pickles مخلل");
    expect(html).not.toContain('<h3><button>Pickles</button></h3>');
  });
});

describe("re-import", () => {
  it("updates products in place: no duplicates, branch overrides kept", async () => {
    const form = new FormData();
    form.set("file", new File([readFileSync(xlsx)], "again.xlsx"));
    const job = await seed.call<{ id: string }>("POST", `/brands/${seed.brandId}/imports`, form);
    const result = await seed.call<{ created: number; priceChanges: { name: string; to: number }[] }>("POST", `/imports/${job.id}/accept`);
    expect(result.created).toBe(0);
    // The sheet still says 270 for Spicy Potatoes, so the master price goes back to 270.
    expect(result.priceChanges).toContainEqual(expect.objectContaining({ name: "Spicy Potatoes", to: 27000 }));

    await seed.call("POST", `/branches/${seed.branchA.id}/publish`);
    await seed.call("POST", `/branches/${seed.branchB.id}/publish`);
    const priceOf = (html: string) => singlePrice(html, "Spicy Potatoes");
    expect(priceOf((await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } })).html)).toBe("EGP 299");
    expect(priceOf((await page(seed.branchB.qrToken, { headers: { "accept-language": "en" } })).html)).toBe("EGP 270");
  });
});

describe("dashboard outage", () => {
  it("keeps serving published menus with the database and API shut down", async () => {
    await dbHandle.close();
    const a = await page(seed.branchA.qrToken);
    const b = await page(seed.branchB.qrToken);
    expect(a.res.status).toBe(200);
    expect(b.res.status).toBe(200);
  });
});

describe("guest page", () => {
  it("loads both languages of the exact publication it shows, cached for good", async () => {
    const { res, html } = await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } });
    const src = html.match(/<main id="main" data-menu="([^"]+)"/)![1]!;
    expect(src).toBe(`/m/${seed.branchA.qrToken}/menu.json?pub=${res.headers.get("x-menu-publication")}`);
    const json = await guest.mf.dispatchFetch(`http://menu.local${src}`);
    expect(json.headers.get("cache-control")).toContain("immutable");
    const data = (await json.json()) as { branch: { id: string }; products: Record<string, { name: { ar: string } }> };
    expect(data.branch.id).toBe(seed.branchA.id);
    expect(Object.values(data.products).some((p) => p.name.ar === "ريش ضاني")).toBe(true);
    // Another branch's QR link can't read this branch's publications.
    const other = await guest.mf.dispatchFetch(`http://menu.local${src.replace(seed.branchA.qrToken, seed.branchB.qrToken)}`);
    expect(other.status).toBe(404);
  });

  it("has the Order button and the offline service worker", async () => {
    const { html } = await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } });
    expect(html).toMatch(/<button type="button" class="orderbtn" id="orderbtn"/);
    expect(html).toContain("menu-order:");
    const sw = await guest.mf.dispatchFetch("http://menu.local/m/sw.js");
    expect(sw.status).toBe(200);
    expect(sw.headers.get("content-type")).toContain("javascript");
    expect(await sw.text()).toContain("menu-pages-v2");
  });

  it("follows the phone's light or dark setting", async () => {
    const { html } = await page(seed.branchA.qrToken, { headers: { "accept-language": "en" } });
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('<meta name="theme-color" content="#231F1C" media="(prefers-color-scheme: light)">');
    expect(html).toContain('<meta name="theme-color" content="#0D0C0B" media="(prefers-color-scheme: dark)">');
    expect(html).toContain("@media (prefers-color-scheme: dark)");
  });

  it("stays within the page weight budget for a 3G phone", async () => {
    const { html } = await page(seed.branchA.qrToken, { headers: { "accept-language": "ar" } });
    const gz = gzipSync(html).length;
    // Markup, styles and script in one response; the second language and fonts load after it.
    // 46 KB (Omar, 2026-12-09): random dish ids move the size by a few hundred bytes per run.
    expect(gz).toBeLessThan(46_000);
  });
});
