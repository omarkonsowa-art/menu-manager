import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { createLocalDb } from "@menu/db/local";
import { missingTexts } from "@menu/core";
import { createApi } from "../apps/api/src/app";
import { MemoryMailer } from "../apps/api/src/email/mailer";
import { say } from "../apps/guest/src/view";
import { seedAccounts, seedSeekhMashwy, type ApiCall } from "../scripts/seed";
import { memoryStore } from "./helpers";

/** Texts in only one language (Deyafa items are Arabic only): found, filled on the Translations page, and shown to guests in the right direction meanwhile. */
const xlsx = fileURLToPath(new URL("./seekh-mashwy-test-prices.xlsx", import.meta.url));

let dbHandle: Awaited<ReturnType<typeof createLocalDb>>;
let owner: ApiCall;
let seed: Awaited<ReturnType<typeof seedSeekhMashwy>>;
let dishId: string;
let sectionId: string;
let optionId: string;
type Catalog = { products: { id: string; name: { en: string; ar: string }; description: { en: string; ar: string }; optionGroups: { id: string; name: { en: string; ar: string }; options: { id: string; name: { en: string; ar: string } }[] }[] }[]; categories: { id: string; name: { en: string; ar: string } }[] };

beforeAll(async () => {
  dbHandle = await createLocalDb();
  const mailer = new MemoryMailer();
  const api = createApi({ db: dbHandle.db, store: memoryStore(), guestBaseUrl: "http://menu.local", mailer, appBaseUrl: "http://app.local" });
  owner = (await seedAccounts(api, dbHandle.db, mailer)).owner;
  seed = await seedSeekhMashwy(owner, xlsx);
  sectionId = (await owner<{ id: string }>("POST", `/brands/${seed.brandId}/categories`, { nameEn: "Grill specials" })).id;
  dishId = (await owner<{ id: string }>("POST", `/brands/${seed.brandId}/products`, { nameAr: "كفتة حاتي", descriptionAr: "كفتة على الفحم", price: 15000, categoryIds: [sectionId] })).id;
  const groups = await owner<{ options: { id: string }[] }[]>("PUT", `/products/${dishId}/option-groups`, { groups: [{ kind: "choice", nameEn: "Bread", nameAr: "العيش", min: null, max: null, options: [{ nameEn: "", nameAr: "عيش بلدي", price: 0 }, { nameEn: "Pita", nameAr: "شامي", price: 0 }] }] });
  optionId = groups[0]!.options[0]!.id;
  await owner("PUT", `/branches/${seed.branchA.id}/products/${dishId}`, { active: true });
});

afterAll(async () => {
  await dbHandle?.close();
});

describe("missing translations", () => {
  it("finds texts written in one language only, not texts missing in both", () => {
    const found = missingTexts(
      [{ id: "p1", name: { en: "", ar: "كفتة" }, description: { en: "", ar: "" }, optionGroups: [{ id: "g1", kind: "choice", name: { en: "Bread", ar: "العيش" }, options: [{ id: "o1", name: { en: "Pita", ar: "" }, price: 0 }] }] }],
      [{ id: "c1", name: { en: "Grill", ar: "" } }],
    );
    expect(found).toEqual([
      { kind: "section", id: "c1", missing: "ar", have: "Grill" },
      { kind: "name", id: "p1", productId: "p1", missing: "en", have: "كفتة" },
      { kind: "option", id: "o1", productId: "p1", missing: "ar", have: "Pita" },
    ]);
  });

  it("marks guest text shown in the other language with its language and direction", () => {
    expect(say({ en: "Kofta", ar: "كفتة" }, "ar")).toBe("كفتة");
    expect(say({ en: "", ar: "كفتة <حاتي>" }, "en")).toBe('<bdi lang="ar" dir="rtl">كفتة &lt;حاتي&gt;</bdi>');
    expect(say({ en: "Pita", ar: "" }, "ar")).toBe('<bdi lang="en" dir="ltr">Pita</bdi>');
    expect(say({ en: "", ar: "" }, "ar")).toBe("");
  });

  it("counts the branch menu's untranslated texts before publishing", async () => {
    const c = await owner<{ untranslated: { ar: number; en: number } }>("GET", `/branches/${seed.branchA.id}/changes`);
    // The section, the dish name, its description and one choice.
    expect(c.untranslated.ar).toBeGreaterThanOrEqual(1);
    expect(c.untranslated.en).toBeGreaterThanOrEqual(3);
  });

  it("fills only empty texts and keeps what someone else saved", async () => {
    await owner("PATCH", `/products/${dishId}`, { nameEn: "Hati kofta" });
    const r = await owner<{ filled: number; skipped: unknown[] }>("PUT", `/brands/${seed.brandId}/translations`, {
      fills: [
        { kind: "name", id: dishId, missing: "en", text: "Kofta" },
        { kind: "description", id: dishId, missing: "en", text: "Charcoal kofta" },
        { kind: "section", id: sectionId, missing: "ar", text: "مشويات خاصة" },
        { kind: "option", id: optionId, missing: "en", text: "Baladi bread" },
      ],
    });
    expect(r).toMatchObject({ filled: 3, skipped: [{ kind: "name", id: dishId }] });
    const cat = await owner<Catalog>("GET", `/brands/${seed.brandId}/catalog/editor`);
    const dish = cat.products.find((p) => p.id === dishId)!;
    expect(dish.name).toEqual({ en: "Hati kofta", ar: "كفتة حاتي" });
    expect(dish.description).toEqual({ en: "Charcoal kofta", ar: "كفتة على الفحم" });
    expect(dish.optionGroups[0]!.options[0]!.name).toEqual({ en: "Baladi bread", ar: "عيش بلدي" });
    expect(cat.categories.find((c) => c.id === sectionId)!.name).toEqual({ en: "Grill specials", ar: "مشويات خاصة" });
  });

  it("refuses empty text, unknown kinds and another brand's items", async () => {
    const put = (fills: unknown) => owner("PUT", `/brands/${seed.brandId}/translations`, { fills }).then(() => 200, (e: { status: number }) => e.status);
    expect(await put([{ kind: "name", id: dishId, missing: "en", text: "  " }])).toBe(400);
    expect(await put([{ kind: "price", id: dishId, missing: "en", text: "x" }])).toBe(400);
    expect(await put([])).toBe(400);
    expect(await put([{ kind: "name", id: "prd_nope", missing: "en", text: "x" }])).toBe(404);
  });
});
