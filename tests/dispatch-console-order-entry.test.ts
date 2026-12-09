import { describe, expect, it } from "vitest";
import type { MenuSnapshot, SnapshotProduct } from "@menu/core";
import { addLine, draftProblems, emptyDraft, menuSections, orderBody, priceCart, repeatOrder, setQuantity, togglePick } from "../apps/dashboard/src/pages/orderEntry";

/** The New order screen's model: cart lines, picks within limits, prices as the server works them out. */
const kofta: SnapshotProduct = {
  id: "kofta",
  name: { en: "Kofta", ar: "كفتة" },
  description: { en: "", ar: "" },
  displayPrice: 24000,
  priceIsFrom: true,
  availability: "available",
  imageUrl: null,
  optionGroups: [
    { id: "size", kind: "size", name: { en: "Size", ar: "الحجم" }, options: [
      { id: "q", name: { en: "1/4 KG", ar: "ربع" }, price: 24000 },
      { id: "h", name: { en: "1/2 KG", ar: "نص" }, price: 46000 },
    ] },
    { id: "extras", kind: "extra", name: { en: "Extras", ar: "إضافات" }, max: 2, options: [
      { id: "t", name: { en: "Tahina", ar: "طحينة" }, price: 1000 },
      { id: "s", name: { en: "Salad", ar: "سلطة" }, price: 1500 },
      { id: "p", name: { en: "Pickles", ar: "مخلل" }, price: 500 },
    ] },
  ],
};
const rice: SnapshotProduct = { ...kofta, id: "rice", name: { en: "Rice", ar: "رز" }, displayPrice: 3000, priceIsFrom: false, optionGroups: [] };
const menu: MenuSnapshot = {
  schema: 1,
  publicationId: "pub",
  publishedAt: "2026-12-01T00:00:00Z",
  brand: { id: "b", slug: "b", name: { en: "Mabroom", ar: "مبروم" } } as MenuSnapshot["brand"],
  branch: { id: "br", slug: "br", name: { en: "Dokki", ar: "الدقي" }, timezone: "Africa/Cairo" },
  categories: [{ id: "grill", name: { en: "Grill", ar: "مشويات" }, productIds: ["kofta", "rice"] }],
  products: { kofta, rice },
  unavailable: [],
};
const at = new Date("2026-12-09T12:00:00Z");

describe("New order model", () => {
  it("counts the same dish with the same picks up on one line, and drops a line at zero", () => {
    let cart = addLine([], "kofta", ["q", "t"]);
    cart = addLine(cart, "kofta", ["t", "q"], 2);
    cart = addLine(cart, "rice", []);
    expect(cart.map((l) => [l.itemId, l.quantity])).toEqual([["kofta", 3], ["rice", 1]]);
    expect(setQuantity(cart, cart[1]!.key, 0).map((l) => l.itemId)).toEqual(["kofta"]);
  });

  it("swaps a size and keeps extras within their limit", () => {
    expect(togglePick(kofta, ["q"], "h")).toEqual(["h"]);
    expect(togglePick(kofta, ["q", "t", "s"], "p")).toEqual(["q", "t", "s"]);
    expect(togglePick(kofta, ["q", "t"], "t")).toEqual(["q"]);
  });

  it("prices lines like the server and flags ones that can't be sold", () => {
    const cart = addLine(addLine([], "kofta", ["h", "t"], 2), "rice", []);
    const priced = priceCart(menu, cart, at);
    expect(priced.lines.map((l) => l.lineTotal)).toEqual([(46000 + 1000) * 2, 3000]);
    expect(priced.subtotal).toBe(97000);
    expect(priceCart(menu, addLine([], "kofta", ["t"]), at).lines[0]!.problems).toEqual(["Kofta: choose one from Size"]);
    expect(priceCart(menu, addLine([], "gone", []), at).lines[0]!.problems).toHaveLength(1);
  });

  it("searches dishes in English or Arabic", () => {
    expect(menuSections(menu, at, "كفت").flatMap((s) => s.products.map((p) => p.id))).toEqual(["kofta"]);
    expect(menuSections(menu, at, "RICE").flatMap((s) => s.products.map((p) => p.id))).toEqual(["rice"]);
  });

  it("repeats a past order with what the menu still has", () => {
    const r = repeatOrder(menu, { id: "o", number: "P-1", branchId: "br", branchName: "Dokki", total: 0, placedAt: "", state: "accepted", items: [
      { itemId: "kofta", name: "Kofta", quantity: 2, options: [{ optionId: "q", name: "1/4" }, { optionId: "gone", name: "Old sauce" }] },
      { itemId: null, name: "Mystery", quantity: 1, options: [] },
    ] });
    expect(r.cart.map((l) => [l.itemId, l.optionIds, l.quantity])).toEqual([["kofta", ["q"], 2]]);
    expect(r.skipped).toEqual(["Mystery"]);
  });

  it("says what's missing and builds the API body", () => {
    const d = { ...emptyDraft(), phone: "0100 123 4567", address: " 12 Syria St ", deliveryFee: 1500 };
    expect(draftProblems(emptyDraft(), [])).toEqual(["Add the customer's phone number", "Add the delivery address", "Add at least one item"]);
    const cart = addLine([], "rice", []);
    expect(draftProblems(d, cart)).toEqual([]);
    expect(orderBody("br", d, cart)).toMatchObject({ source: "phone", channel: "delivery", address: { text: "12 Syria St" }, deliveryFee: 1500, scheduledFor: null, items: [{ itemId: "rice", quantity: 1, optionIds: [] }] });
    expect(orderBody("br", { ...d, channel: "pickup" }, cart)).toMatchObject({ address: null, deliveryFee: 0 });
  });
});
