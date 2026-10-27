import { describe, expect, it } from "vitest";
import { applyDiscount, priceAt, type PromotionInput } from "./promotions";
import { localToInstant } from "./schedule";
import { buildSnapshot, checkSource, menuAt, type SnapshotInput } from "./snapshot";
import type { CatalogProduct } from "./types";

const CAIRO = "Africa/Cairo";
const at = (local: string) => localToInstant(local, CAIRO);
const L = (en: string) => ({ en, ar: en });

const filetto: CatalogProduct = { id: "filetto", name: L("Filetto"), description: L(""), price: 14000, imageUrl: null, optionGroups: [] };
const pizza: CatalogProduct = {
  id: "pizza",
  name: L("Pizza"),
  description: L(""),
  price: null,
  imageUrl: null,
  optionGroups: [
    { id: "g-size", kind: "size", name: L("Size"), options: [{ id: "s", name: L("Small"), price: 10000 }, { id: "l", name: L("Large"), price: 16000 }] },
    { id: "g-extra", kind: "extra", name: L("Extras"), options: [{ id: "cheese", name: L("Extra cheese"), price: 2000 }] },
  ],
};
const eggs: CatalogProduct = { id: "eggs", name: L("Eggs"), description: L(""), price: 6000, imageUrl: null, optionGroups: [] };

const promo = (p: Partial<PromotionInput> & Pick<PromotionInput, "id" | "kind" | "value">): PromotionInput => ({
  name: L(p.id), priority: 0, schedule: null, allowZeroPrice: false, productIds: [], categoryIds: [], optionIds: [], ...p,
});

const input = (promotions: PromotionInput[], extra: Partial<SnapshotInput> = {}): SnapshotInput => ({
  publicationId: "pub",
  publishedAt: "2026-01-01T00:00:00Z",
  brand: { id: "b", slug: "b", name: L("Brand"), defaultLocale: "en", currency: "EGP", theme: { primary: "", background: "", surface: "", text: "", fontEn: "", fontAr: "" }, notice: null },
  branch: { id: "br", slug: "br", name: L("Branch"), timezone: CAIRO },
  categories: [
    { id: "mains", name: L("Mains"), productIds: ["filetto", "pizza"] },
    { id: "best", name: L("Bestsellers"), productIds: ["filetto"] },
    { id: "breakfast", name: L("Breakfast"), productIds: ["eggs"] },
  ],
  products: [filetto, pizza, eggs],
  branchStates: ["filetto", "pizza", "eggs"].map((productId) => ({ productId, availability: "available" as const, priceOverride: null, optionPriceOverrides: {} })),
  promotions,
  ...extra,
});

describe("discount arithmetic (PRD section 5 example)", () => {
  it("140 with 10% off is 126, 15 off is 125, a fixed 120 is 120", () => {
    expect(applyDiscount("percent_off", 10, 14000)).toBe(12600);
    expect(applyDiscount("amount_off", 1500, 14000)).toBe(12500);
    expect(applyDiscount("fixed_price", 12000, 14000)).toBe(12000);
  });
  it("rounds once to the piastre", () => {
    expect(applyDiscount("percent_off", 33, 999)).toBe(669);
  });
});

describe("offers in the published menu", () => {
  it("shows a box priced by its choices from its cheapest full pick, and a percentage offer lowers its choices", () => {
    const box: CatalogProduct = {
      id: "box", name: L("Box"), description: L(""), price: null, imageUrl: null,
      optionGroups: [{ id: "g-sw", kind: "choice", name: L("Sandwiches"), min: 2, max: 2, options: [{ id: "a", name: L("A"), price: 9000 }, { id: "b", name: L("B"), price: 8000 }, { id: "c", name: L("C"), price: 12000 }] }],
    };
    const states = (ids: string[]) => ids.map((productId) => ({ productId, availability: "available" as const, priceOverride: null, optionPriceOverrides: {} }));
    const plain = buildSnapshot({ ...input([]), products: [filetto, pizza, eggs, box], branchStates: states(["filetto", "pizza", "eggs", "box"]), categories: [{ id: "mains", name: L("Mains"), productIds: ["box"] }] });
    expect(priceAt(plain.products.box!, new Date(), CAIRO)).toMatchObject({ displayPrice: 17000, priceIsFrom: true, wasPrice: null, base: null });

    const src = { ...input([promo({ id: "ten", kind: "percent_off", value: 10, productIds: ["box"] }), promo({ id: "fix", kind: "fixed_price", value: 5000, productIds: ["box"] })]), products: [filetto, pizza, eggs, box], branchStates: states(["filetto", "pizza", "eggs", "box"]), categories: [{ id: "mains", name: L("Mains"), productIds: ["box"] }] };
    const offered = buildSnapshot(src);
    expect(priceAt(offered.products.box!, new Date(), CAIRO)).toMatchObject({ displayPrice: 15300, priceIsFrom: true, wasPrice: 17000, optionPrices: { a: 8100, b: 7200, c: 10800 } });
    expect(checkSource(src).warnings.some((w) => w.promotionId === "fix" && w.text.includes("only a percentage"))).toBe(true);
  });

  it("shows the branch price struck through beside the offer price, and names the promotion", () => {
    const snap = buildSnapshot(input([promo({ id: "ten", kind: "percent_off", value: 10, productIds: ["filetto"] })]));
    const now = priceAt(snap.products.filetto!, new Date(), CAIRO);
    expect(now).toMatchObject({ displayPrice: 12600, wasPrice: 14000, promotionIds: ["ten"] });
    expect(snap.promotions).toEqual([{ id: "ten", name: L("ten"), schedule: null }]);
  });

  it("applies the offer to the branch override, not the master price", () => {
    const snap = buildSnapshot({ ...input([promo({ id: "ten", kind: "percent_off", value: 10, productIds: ["filetto"] })]), branchStates: [{ productId: "filetto", availability: "available", priceOverride: 15000, optionPriceOverrides: {} }] });
    expect(priceAt(snap.products.filetto!, new Date(), CAIRO)).toMatchObject({ displayPrice: 13500, wasPrice: 15000 });
  });

  it("discounts every size of a whole-product offer but leaves extras alone", () => {
    const snap = buildSnapshot(input([promo({ id: "off", kind: "amount_off", value: 2000, productIds: ["pizza"] })]));
    const now = priceAt(snap.products.pizza!, new Date(), CAIRO);
    expect(now).toMatchObject({ displayPrice: 8000, priceIsFrom: true, wasPrice: 10000, optionPrices: { s: 8000, l: 14000 } });
    expect(now.optionPrices.cheese).toBeUndefined();
  });

  it("counts a dish placed in two targeted sections once", () => {
    const snap = buildSnapshot(input([promo({ id: "cat", kind: "amount_off", value: 1000, categoryIds: ["mains", "best"] })]));
    expect(snap.products.filetto!.offers).toHaveLength(1);
  });

  it("only turns on during its hours (happy hour), with [start, end) boundaries", () => {
    const happy = promo({ id: "happy", kind: "fixed_price", value: 12000, productIds: ["filetto"], schedule: { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "17:00", end: "19:00" }] } });
    const p = buildSnapshot(input([happy])).products.filetto!;
    expect(priceAt(p, at("2026-01-10T16:59"), CAIRO).displayPrice).toBe(14000);
    expect(priceAt(p, at("2026-01-10T17:00"), CAIRO).displayPrice).toBe(12000);
    expect(priceAt(p, at("2026-01-10T19:00"), CAIRO)).toMatchObject({ displayPrice: 14000, wasPrice: null, promotionIds: [] });
  });

  it("never stacks: the higher priority offer wins while both are on", () => {
    const always = promo({ id: "always", kind: "percent_off", value: 10, productIds: ["filetto"], priority: 1 });
    const happy = promo({ id: "happy", kind: "percent_off", value: 25, productIds: ["filetto"], priority: 5, schedule: { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "17:00", end: "19:00" }] } });
    const p = buildSnapshot(input([always, happy])).products.filetto!;
    expect(priceAt(p, at("2026-01-10T18:00"), CAIRO)).toMatchObject({ displayPrice: 10500, promotionIds: ["happy"] });
    expect(priceAt(p, at("2026-01-10T20:00"), CAIRO)).toMatchObject({ displayPrice: 12600, promotionIds: ["always"] });
  });

  it("skips offers that don't lower the price or would make it free without permission", () => {
    const { warnings } = checkSource(input([promo({ id: "high", kind: "fixed_price", value: 20000, productIds: ["filetto"] }), promo({ id: "free", kind: "amount_off", value: 6000, productIds: ["eggs"], priority: 1 })]));
    expect(warnings.map((w) => w.promotionId).sort()).toEqual(["free", "free", "high", "high"]);
    const snap = buildSnapshot(input([promo({ id: "free", kind: "amount_off", value: 6000, productIds: ["eggs"], allowZeroPrice: true })]));
    expect(priceAt(snap.products.eggs!, new Date(), CAIRO).displayPrice).toBe(0);
  });
});

describe("publish checks", () => {
  it("blocks equal-priority offers on the same price that can overlap", () => {
    const a = promo({ id: "a", kind: "percent_off", value: 10, productIds: ["filetto"] });
    const b = promo({ id: "b", kind: "amount_off", value: 500, categoryIds: ["best"] });
    expect(checkSource(input([a, b])).problems).toHaveLength(1);
    expect(checkSource(input([a, { ...b, priority: 1 }])).problems).toEqual([]);
    expect(checkSource(input([{ ...a, schedule: { until: "2026-02-01T00:00" } }, { ...b, schedule: { from: "2026-02-01T00:00" } }])).problems).toEqual([]);
  });

  it("rejects bad percentages", () => {
    expect(checkSource(input([promo({ id: "x", kind: "percent_off", value: 120, productIds: ["filetto"] })])).problems).toHaveLength(1);
  });

  it("needs a fallback menu once a branch has scheduled menus", () => {
    const menus = [{ id: "m-bf", name: L("Breakfast"), priority: 1, fallback: false, schedule: null, categoryIds: ["breakfast"] }];
    expect(checkSource(input([], { menus })).problems).toHaveLength(1);
  });
});

describe("scheduled menus", () => {
  const menus = [
    { id: "m-bf", name: L("Breakfast"), priority: 10, fallback: false, schedule: { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "12:00" }] }, categoryIds: ["breakfast"] },
    { id: "m-all", name: L("All day"), priority: 0, fallback: true, schedule: null, categoryIds: ["mains", "best"] },
  ];

  it("shows the breakfast menu in the morning and the fallback after it ends", () => {
    const snap = buildSnapshot(input([], { menus }));
    const morning = menuAt(snap, at("2026-01-10T09:00"));
    expect(morning.categories.map((c) => c.id)).toEqual(["breakfast"]);
    expect(morning.unavailable.map((u) => u.id).sort()).toEqual(["filetto", "pizza"]);
    expect(morning.nextChange?.toISOString()).toBe(at("2026-01-10T12:00").toISOString());
    expect(menuAt(snap, at("2026-01-10T12:00")).categories.map((c) => c.id)).toEqual(["mains", "best"]);
  });

  it("shows every section when the branch has no scheduled menus", () => {
    expect(menuAt(buildSnapshot(input([])), new Date()).categories).toHaveLength(3);
  });
});
