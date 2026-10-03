import { describe, expect, it } from "vitest";
import { groupLimits, limitsLabel, optionGroupProblems } from "./options";
import { resolveBranchProduct } from "./pricing";
import { checkSource } from "./snapshot";
import type { BranchProductState, CatalogProduct } from "./types";

const name = { en: "Sides", ar: "أطباق جانبية" };
const product: CatalogProduct = {
  id: "p1",
  name: { en: "Mixed grill", ar: "مشويات مشكلة" },
  description: { en: "", ar: "" },
  price: null,
  imageUrl: null,
  optionGroups: [
    { id: "size", kind: "size", name: { en: "Size", ar: "الحجم" }, options: [
      { id: "s1", name: { en: "1/4 KG", ar: "ربع" }, price: 24000 },
      { id: "s2", name: { en: "1/2 KG", ar: "نص" }, price: 46000 },
    ] },
    { id: "sides", kind: "choice", name, min: 2, max: 2, options: [
      { id: "c1", name: { en: "Rice", ar: "رز" }, price: 0 },
      { id: "c2", name: { en: "Salad", ar: "سلطة" }, price: 0 },
      { id: "c3", name: { en: "Fries", ar: "بطاطس" }, price: 1500 },
    ] },
  ],
};
const state = (s: Partial<BranchProductState> = {}): BranchProductState => ({ productId: "p1", availability: "available", priceOverride: null, optionPriceOverrides: {}, ...s });

describe("group limits", () => {
  it("defaults by kind: one size, one choice, any extras", () => {
    expect(groupLimits({ kind: "size", min: 3, max: 5 })).toEqual({ min: 1, max: 1 });
    expect(groupLimits({ kind: "choice" })).toEqual({ min: 1, max: 1 });
    expect(groupLimits({ kind: "extra" })).toEqual({ min: 0, max: null });
    expect(groupLimits({ kind: "extra", max: 3 })).toEqual({ min: 0, max: 3 });
    expect(groupLimits({ kind: "choice", min: 0 })).toEqual({ min: 0, max: 1 });
  });

  it("rejects a minimum above the maximum and too few options for a required group", () => {
    expect(optionGroupProblems({ kind: "extra", name, min: 3, max: 2 }, 5)).toEqual(["Sides: the minimum (3) is more than the maximum (2)"]);
    expect(optionGroupProblems({ kind: "choice", name, min: 2, max: 2 }, 1)).toEqual(["Sides: guests must choose 2, but only 1 option is offered"]);
    expect(optionGroupProblems({ kind: "extra", name, max: 0 }, 2)[0]).toMatch(/at least 1/);
    expect(optionGroupProblems({ kind: "extra", name, min: 1.5 }, 2)[0]).toMatch(/whole numbers/);
    expect(optionGroupProblems({ kind: "extra", name, min: 1, max: 3 }, 2)).toEqual([]);
  });

  it("labels limits for guests in both languages", () => {
    expect(limitsLabel({ min: 1, max: 1 }, "en")).toBe("Choose 1");
    expect(limitsLabel({ min: 0, max: 3 }, "en")).toBe("Choose up to 3");
    expect(limitsLabel({ min: 2, max: 4 }, "en")).toBe("Choose 2 to 4");
    expect(limitsLabel({ min: 2, max: null }, "en")).toBe("Choose at least 2");
    expect(limitsLabel({ min: 0, max: null }, "en")).toBe("");
    expect(limitsLabel({ min: 0, max: 3 }, "ar")).toBe("اختر حتى 3");
  });
});

describe("option availability at a branch", () => {
  it("leaves hidden options out, marks sold-out ones and keeps the limits", () => {
    const r = resolveBranchProduct(product, state({ optionAvailability: { c3: "hidden", c2: "sold_out" } }))!;
    const sides = r.optionGroups[1]!;
    expect(sides.options.map((o) => o.id)).toEqual(["c1", "c2"]);
    expect(sides.options[1]!.availability).toBe("sold_out");
    expect(sides.options[0]).not.toHaveProperty("availability");
    expect([sides.min, sides.max]).toEqual([2, 2]);
    // Sizes never carry limits in the snapshot.
    expect(r.optionGroups[0]).not.toHaveProperty("min");
  });

  it("takes the from price from sizes guests can pick", () => {
    expect(resolveBranchProduct(product, state())!.displayPrice).toBe(24000);
    const r = resolveBranchProduct(product, state({ optionAvailability: { s1: "sold_out" } }))!;
    expect(r.displayPrice).toBe(46000);
    expect(r.priceIsFrom).toBe(false);
    // Every size sold out: still show the cheapest.
    expect(resolveBranchProduct(product, state({ optionAvailability: { s1: "sold_out", s2: "sold_out" } }))!.displayPrice).toBe(24000);
  });

  it("blocks publishing when hidden options leave a required group short", () => {
    const base = {
      brand: { id: "b", slug: "b", name: { en: "B", ar: "ب" }, defaultLocale: "en" as const, currency: "EGP", theme: { primary: "", background: "", surface: "", text: "", fontEn: "", fontAr: "" }, notice: null },
      branch: { id: "br", slug: "br", name: { en: "Br", ar: "فرع" } },
      categories: [{ id: "c", name: { en: "Grill", ar: "مشويات" }, productIds: ["p1"] }],
      products: [product],
    };
    expect(checkSource({ ...base, branchStates: [state({ optionAvailability: { c3: "sold_out", c2: "sold_out" } })] }).problems).toEqual([]);
    expect(checkSource({ ...base, branchStates: [state({ optionAvailability: { c3: "hidden", c2: "hidden" } })] }).problems).toEqual([
      "Mixed grill, Sides: guests must choose 2, but only 1 option is offered",
    ]);
  });
});
