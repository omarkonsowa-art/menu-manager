import { describe, expect, it } from "vitest";
import { cheapestPrice, formatMoney, resolveBranchProduct } from "./pricing";
import type { BranchProductState, CatalogProduct } from "./types";

const product: CatalogProduct = {
  id: "p1",
  name: { en: "Kofta", ar: "كفتة" },
  description: { en: "", ar: "" },
  price: 32000,
  imageUrl: null,
  optionGroups: [],
};
const state = (s: Partial<BranchProductState> = {}): BranchProductState => ({ productId: "p1", availability: "available", priceOverride: null, optionPriceOverrides: {}, ...s });

describe("resolveBranchProduct", () => {
  it("uses the master price without an override", () => {
    expect(resolveBranchProduct(product, state())!.displayPrice).toBe(32000);
  });
  it("uses the branch override when set", () => {
    expect(resolveBranchProduct(product, state({ priceOverride: 35000 }))!.displayPrice).toBe(35000);
  });
  it("hides hidden products", () => {
    expect(resolveBranchProduct(product, state({ availability: "hidden" }))).toBeNull();
  });
  it("shows the cheapest size as a from price, with branch option overrides applied", () => {
    const sized: CatalogProduct = {
      ...product,
      optionGroups: [{ id: "g", kind: "size", name: { en: "Size", ar: "الحجم" }, options: [
        { id: "o1", name: { en: "1/4 KG", ar: "ربع كيلو" }, price: 24000 },
        { id: "o2", name: { en: "1 KG", ar: "كيلو" }, price: 96500 },
      ] }],
    };
    const r = resolveBranchProduct(sized, state({ optionPriceOverrides: { o1: 25000 } }))!;
    expect(r.displayPrice).toBe(25000);
    expect(r.priceIsFrom).toBe(true);
    expect(r.optionGroups[0]!.options[0]!.price).toBe(25000);
  });
});

describe("formatMoney", () => {
  it("formats EGP in both languages", () => {
    expect(formatMoney(27000, "EGP", "en")).toBe("EGP 270");
    expect(formatMoney(27050, "EGP", "ar")).toBe("270.50 ج.م");
  });
});

describe("cheapestPrice (dishes priced by their choices)", () => {
  const opt = (price: number, availability?: "sold_out") => ({ price, ...(availability ? { availability } : {}) });
  it("prices a box with no price of its own from the cheapest required picks", () => {
    const box = [
      { kind: "choice" as const, min: 4, max: 4, options: [opt(9000), opt(8000), opt(11000), opt(8500), opt(9500)] },
      { kind: "choice" as const, options: [opt(0), opt(1500)] },
      { kind: "extra" as const, options: [opt(2000)] },
    ];
    expect(cheapestPrice(null, box)).toEqual({ price: 8000 + 8500 + 9000 + 9500, from: true });
    expect(cheapestPrice(0, box)).toEqual({ price: 35000, from: true });
  });
  it("skips sold-out picks, and keeps a dish's own price or cheapest size without adding choices", () => {
    const choice = { kind: "choice" as const, options: [opt(500, "sold_out"), opt(1000), opt(2000)] };
    expect(cheapestPrice(null, [choice])).toEqual({ price: 1000, from: true });
    expect(cheapestPrice(7000, [choice])).toEqual({ price: 7000, from: false });
    expect(cheapestPrice(null, [{ kind: "size", options: [opt(10000), opt(14000)] }, choice])).toEqual({ price: 10000, from: true });
  });
  it("leaves a plain dish, free choices and optional extras as they were", () => {
    expect(cheapestPrice(14000, [{ kind: "choice", options: [opt(0), opt(0)] }, { kind: "extra", options: [opt(2000)] }])).toEqual({ price: 14000, from: false });
    expect(cheapestPrice(null, [{ kind: "choice", options: [opt(0)] }])).toEqual({ price: null, from: false });
    expect(cheapestPrice(null, [])).toEqual({ price: null, from: false });
  });
});
