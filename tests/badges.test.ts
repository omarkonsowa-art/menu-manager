import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { BADGES, cleanTags, DIETARY, dietaryOnMenu, type MenuSnapshot } from "@menu/core";
import { createLocalDb } from "@menu/db/local";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { renderMenu } from "../apps/guest/src/render";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/**
 * Dish badges and dietary tags (PRD sections 4 to 6): set by hand on the master catalog, carried
 * into the published menu only where set, shown on the dish card in both languages, and offered
 * to guests as filter chips only for the dietary tags that are actually on the menu.
 */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let api: ReturnType<typeof createApi>;
let store: ReturnType<typeof memoryStore>;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let owner: ApiCall;
let token: string;
type Dish = { id: string; name: { en: string }; badges?: string[]; dietary?: string[] };
let dishes: Dish[];

const live = (branchId: string): MenuSnapshot => store.liveSnapshot(branchId)!;
const cardOf = (page: string, productId: string) => page.match(new RegExp(`<div role="button" tabindex="0" class="dish[^"]*" data-product-id="${productId}"[\\s\\S]*?(?=<div role="button"|</section>)`))?.[0] ?? "";
const patch = (id: string, body: unknown) =>
  api.request(`/api/products/${id}`, { method: "PATCH", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
const catalog = async () => (await owner<{ products: Dish[] }>("GET", `/brands/${seed.brandId}/catalog`)).products;
const publish = () => owner("POST", `/branches/${seed.branchA.id}/publish`);

beforeAll(async () => {
  dbHandle = await createLocalDb();
  store = memoryStore();
  const mailer = new MemoryMailer();
  api = createApi({ db: dbHandle.db, store, guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  const accounts = await seedAccounts(api, dbHandle.db, mailer);
  owner = accounts.owner;
  token = accounts.owners[0]!.token;
  seed = await seedSeekhMashwy(owner, xlsx);
  dishes = await catalog();
});

afterAll(async () => {
  await dbHandle?.close().catch(() => {});
});

describe("tag helpers", () => {
  it("keep known values once, in display order", () => {
    expect(cleanTags(["spicy", "new", "spicy"], BADGES)).toEqual(["new", "spicy"]);
    expect(cleanTags(["vegan", "halal"], DIETARY)).toEqual(["vegan"]);
    expect(cleanTags("vegan", DIETARY)).toBeNull();
    expect(cleanTags([1], DIETARY)).toBeNull();
  });

  it("list only the dietary tags some dish carries", () => {
    expect(dietaryOnMenu([{}, { dietary: [] }])).toEqual([]);
    expect(dietaryOnMenu([{ dietary: ["vegan"] }, { dietary: ["vegetarian", "vegan"] }])).toEqual(["vegetarian", "vegan"]);
  });
});

describe("dish badges and dietary tags", () => {
  it("start empty: imported dishes carry none, and the guest page has no filter chips", async () => {
    expect(dishes.some((d) => "badges" in d || "dietary" in d)).toBe(false);
    const page = renderMenu(live(seed.branchA.id), "en", "qr");
    expect(page).toContain('<div class="diets" id="diets"></div>');
    expect(page).not.toContain('class="diet-chip"');
  });

  it("only accept the known badges and dietary tags", async () => {
    const res = await patch(dishes[0]!.id, { badges: ["new", "chef-special"] });
    expect(res.status).toBe(400);
    expect((await patch(dishes[0]!.id, { dietary: "vegan" })).status).toBe(400);
    expect((await catalog())[0]).not.toHaveProperty("badges");
  });

  it("are saved on the master catalog in display order", async () => {
    expect((await patch(dishes[0]!.id, { badges: ["spicy", "new"] })).status).toBe(200);
    expect((await patch(dishes[1]!.id, { dietary: ["vegetarian"], badges: ["bestseller"] })).status).toBe(200);
    const now = await catalog();
    expect(now[0]).toMatchObject({ badges: ["new", "spicy"] });
    expect(now[0]).not.toHaveProperty("dietary");
    expect(now[1]).toMatchObject({ badges: ["bestseller"], dietary: ["vegetarian"] });
  });

  it("show in the branch's pending changes as a catalog change", async () => {
    const pending = await owner<{ changes: { category: string; text: string; productId?: string }[] }>("GET", `/branches/${seed.branchA.id}/changes`);
    const tagChanges = pending.changes.filter((c) => c.text.endsWith("badges or dietary tags changed"));
    expect(tagChanges.map((c) => [c.category, c.productId])).toEqual([
      ["catalog", dishes[0]!.id],
      ["catalog", dishes[1]!.id],
    ]);
  });

  it("reach guests on publish, on the card and in both languages", async () => {
    await publish();
    const snap = live(seed.branchA.id);
    const [a, b] = [dishes[0]!.id, dishes[1]!.id];
    expect(snap.products[a]).toMatchObject({ badges: ["new", "spicy"] });
    expect(snap.products[a]).not.toHaveProperty("dietary");
    expect(snap.products[b]).toMatchObject({ badges: ["bestseller"], dietary: ["vegetarian"] });
    // Untagged dishes stay exactly as before.
    expect(Object.values(snap.products).filter((p) => p.badges || p.dietary)).toHaveLength(2);

    const en = renderMenu(snap, "en", "qr");
    expect(cardOf(en, a)).toContain('<span class="tag b-new">New</span><span class="tag b-spicy">Spicy</span>');
    expect(cardOf(en, b)).toContain('<span class="tag diet">Vegetarian</span>');
    const ar = renderMenu(snap, "ar", "qr");
    expect(cardOf(ar, a)).toContain(">حار</span>");
    expect(cardOf(ar, b)).toContain(">نباتي</span>");
  });

  it("offer filter chips only for dietary tags on the menu", async () => {
    const page = renderMenu(live(seed.branchA.id), "en", "qr");
    expect(page.match(/class="diet-chip"/g)).toHaveLength(1);
    expect(page).toContain('data-diet="vegetarian" aria-pressed="false">Vegetarian</button>');
    expect(page).not.toContain('data-diet="vegan"');
  });

  it("can be cleared", async () => {
    expect((await patch(dishes[1]!.id, { dietary: [], badges: [] })).status).toBe(200);
    await publish();
    const snap = live(seed.branchA.id);
    expect(snap.products[dishes[1]!.id]).not.toHaveProperty("dietary");
    expect(renderMenu(snap, "en", "qr")).not.toContain('class="diet-chip"');
  });
});
