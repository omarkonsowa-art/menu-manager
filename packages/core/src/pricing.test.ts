import { describe, expect, it } from "vitest";
import { formatMoney, resolveBranchProduct } from "./pricing";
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
