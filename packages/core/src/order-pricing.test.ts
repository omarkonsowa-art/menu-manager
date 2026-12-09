import { describe, expect, it } from "vitest";
import { priceLine } from "./order-pricing";
import { priceAt } from "./promotions";
import type { SnapshotProduct } from "./types";

const kofta: SnapshotProduct = {
  id: "p1",
  name: { en: "Kofta", ar: "كفتة" },
  description: { en: "", ar: "" },
  displayPrice: 24000,
  priceIsFrom: true,
  availability: "available",
  imageUrl: null,
  optionGroups: [
    { id: "size", kind: "size", name: { en: "Size", ar: "الحجم" }, options: [
      { id: "q", name: { en: "1/4 KG", ar: "ربع كيلو" }, price: 24000 },
      { id: "k", name: { en: "1 KG", ar: "كيلو" }, price: 96500, availability: "sold_out" },
    ] },
    { id: "bread", kind: "choice", name: { en: "Bread", ar: "العيش" }, options: [
      { id: "b1", name: { en: "Baladi", ar: "بلدي" }, price: 0 },
      { id: "b2", name: { en: "Shami", ar: "شامي" }, price: 500 },
    ] },
    { id: "extras", kind: "extra", name: { en: "Extras", ar: "إضافات" }, max: 2, options: [
      { id: "e1", name: { en: "Tahina", ar: "طحينة" }, price: 1000 },
      { id: "e2", name: { en: "Salad", ar: "سلطة" }, price: 1500 },
      { id: "e3", name: { en: "Pickles", ar: "مخلل" }, price: 500 },
    ] },
  ],
};
const at = new Date("2026-12-09T12:00:00Z");
const now = (p: SnapshotProduct) => priceAt(p, at, "Africa/Cairo");

describe("priceLine", () => {
  it("takes the size's full price and adds choices and extras", () => {
    const { line, problems } = priceLine(kofta, ["q", "b2", "e1", "e2"], now(kofta));
    expect(problems).toEqual([]);
    expect(line!.unitPrice).toBe(24000 + 500 + 1000 + 1500);
    expect(line!.options.map((o) => o.id)).toEqual(["q", "b2", "e1", "e2"]);
  });

  it("refuses missing required picks, too many extras, sold-out and foreign options", () => {
    expect(priceLine(kofta, ["b1"], now(kofta)).problems).toEqual(["Kofta: choose one from Size"]);
    expect(priceLine(kofta, ["q", "b1", "e1", "e2", "e3"], now(kofta)).problems).toEqual(["Kofta: choose at most 2 from Extras"]);
    expect(priceLine(kofta, ["k", "b1"], now(kofta)).problems).toEqual(["Kofta: 1 KG is sold out"]);
    expect(priceLine(kofta, ["q", "b1", "nope"], now(kofta)).problems).toEqual(["Kofta: one of the options isn't on this dish"]);
    expect(priceLine({ ...kofta, availability: "sold_out" }, ["q", "b1"], now(kofta)).problems).toEqual(["Kofta is sold out"]);
  });

  it("uses the dish's own price without sizes, and offers on now", () => {
    const plain: SnapshotProduct = { ...kofta, displayPrice: 30000, priceIsFrom: false, optionGroups: [], offers: [{ promotionId: "pr", name: { en: "Deal", ar: "عرض" }, priority: 1, schedule: null, base: 25000, options: {} }] };
    expect(priceLine(plain, [], now(plain)).line!.unitPrice).toBe(25000);
    expect(priceLine({ ...plain, offers: undefined }, [], now({ ...plain, offers: undefined })).line!.unitPrice).toBe(30000);
  });
});
