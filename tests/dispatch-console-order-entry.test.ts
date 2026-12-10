import { describe, expect, it } from "vitest";
import type { MenuSnapshot, SnapshotProduct } from "@menu/core";
import { addLine, canChange, editFromOrder, draftProblems, emptyDraft, fromSaved, mapsLink, menuSections, orderBody, parseLocation, zoneFee, priceCart, repeatOrder, setQuantity, togglePick } from "../apps/dashboard/src/pages/orderEntry";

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

describe("address pin", () => {
  it("reads the point out of shared map links and typed coordinates", () => {
    const door = { lat: 31.2156, lng: 29.9553 };
    expect(parseLocation("31.2156, 29.9553")).toEqual(door);
    expect(parseLocation(" 31.2156 29.9553 ")).toEqual(door);
    // WhatsApp's "share location" link, encoded.
    expect(parseLocation("https://maps.google.com/maps?q=31.2156%2C29.9553&z=17&hl=en")).toEqual(door);
    // A Google place link: the place (!3d!4d), not where the map was looking (@).
    expect(parseLocation("https://www.google.com/maps/place/Kofta/@31.2,29.9,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d31.2156!4d29.9553")).toEqual(door);
    expect(parseLocation("https://maps.apple.com/?ll=31.2156,29.9553&q=Pin")).toEqual(door);
    expect(parseLocation("https://www.google.com/maps/@31.2156,29.9553,15z")).toEqual(door);
    expect(parseLocation("https://www.google.com/maps/search/?api=1&query=31.2156,29.9553")).toEqual(door);
  });

  it("gives nothing for short links, words and impossible points", () => {
    expect(parseLocation("https://maps.app.goo.gl/AbC123")).toBeNull();
    expect(parseLocation("near the mosque")).toBeNull();
    expect(parseLocation("0, 0")).toBeNull();
    expect(parseLocation("120, 29")).toBeNull();
    expect(parseLocation("")).toBeNull();
  });

  it("sends the pin with a delivery address, and a saved address brings its pin back", () => {
    const pin = { lat: 31.2156, lng: 29.9553 };
    const draft = { ...emptyDraft(), phone: "01001234567", address: "14 Syria St", pin };
    expect(orderBody("b1", draft, []).address).toEqual({ text: "14 Syria St", area: null, lat: pin.lat, lng: pin.lng, notes: null });
    expect(orderBody("b1", { ...draft, channel: "pickup" }, []).address).toBeNull();
    expect(orderBody("b1", { ...draft, pin: null }, []).address).toMatchObject({ lat: null, lng: null });
    const saved = { id: "a1", text: "14 Syria St", area: "Roushdy", lat: pin.lat, lng: pin.lng, notes: "3rd floor", lastUsedAt: null };
    expect(fromSaved(saved)).toEqual({ address: "14 Syria St", area: "Roushdy", addressNotes: "3rd floor", pin });
    expect(fromSaved({ ...saved, lat: null })).toMatchObject({ pin: null });
    expect(parseLocation(mapsLink(pin))).toEqual(pin);
  });
});

describe("changing a taken order", () => {
  const taken = {
    source: "whatsapp",
    channel: "delivery",
    commercialState: "accepted",
    deliveryFee: 1500,
    paymentType: "card",
    scheduledFor: null,
    notes: "Ring twice",
    customer: { name: "Mona", phone: "01001234567" },
    address: { text: "12 Syria St", area: "Roushdy", lat: 31.2156, lng: 29.9553, notes: "3rd floor" },
    delivery: { deliveryState: "assigned" },
    items: [
      { itemId: "kofta", name: "Kofta", quantity: 2, notes: "Well done", options: [{ optionId: "h" }, { optionId: "t" }] },
      { itemId: "gone", name: "Old dish", quantity: 1, notes: null, options: [] },
      { itemId: "rice", name: "Rice", quantity: 1, notes: null, options: [] },
    ],
  };

  it("fills the screen from the order, keeping line notes and leaving out what's off the menu", () => {
    const r = editFromOrder(menu, taken);
    expect(r.draft).toMatchObject({ source: "whatsapp", channel: "delivery", phone: "01001234567", name: "Mona", address: "12 Syria St", area: "Roushdy", addressNotes: "3rd floor", pin: { lat: 31.2156, lng: 29.9553 }, deliveryFee: 1500, paymentType: "card", notes: "Ring twice", scheduledFor: "" });
    expect(r.cart.map((l) => [l.itemId, l.optionIds, l.quantity, l.notes])).toEqual([["kofta", ["h", "t"], 2, "Well done"], ["rice", [], 1, ""]]);
    expect(r.skipped).toEqual(["Old dish"]);
    expect(new Set(r.cart.map((l) => l.key)).size).toBe(2);
    const later = editFromOrder(menu, { ...taken, scheduledFor: new Date(2026, 11, 9, 19, 5).toISOString() });
    expect(later.draft.scheduledFor).toBe("2026-12-09T19:05");
  });

  it("allows changes only to open phone and WhatsApp orders the driver doesn't have", () => {
    expect(canChange(taken)).toBe(true);
    expect(canChange({ ...taken, delivery: null })).toBe(true);
    expect(canChange({ ...taken, delivery: { deliveryState: "picked_up" } })).toBe(false);
    expect(canChange({ ...taken, commercialState: "cancelled" })).toBe(false);
    expect(canChange({ ...taken, source: "crumb_online" })).toBe(false);
  });
});

describe("delivery zone fee", () => {
  const quote = { hasZones: true, deliverable: true, zone: { id: "z", nameEn: "Roushdy", nameAr: "رشدي" }, deliveryFee: 2000, minOrder: 15000, shortBy: 0, freeOver: 50000 };
  it("charges the zone's fee once the address is pinned in a zone, whatever was typed", () => {
    expect(zoneFee(quote, 900)).toEqual({ fee: 2000, fromZone: true, problem: null });
    expect(zoneFee({ ...quote, deliveryFee: 0 }, 900).fee).toBe(0);
  });
  it("keeps the typed fee without a pin or without zones", () => {
    expect(zoneFee(null, 900)).toEqual({ fee: 900, fromZone: false, problem: null });
    expect(zoneFee({ ...quote, hasZones: false, deliverable: false }, 900)).toEqual({ fee: 900, fromZone: false, problem: null });
  });
  it("stops orders outside every zone or under the zone's minimum", () => {
    expect(zoneFee({ ...quote, deliverable: false, zone: null, deliveryFee: null }, 900).problem?.text).toMatch(/outside/);
    expect(zoneFee({ ...quote, shortBy: 4000 }, 900)).toMatchObject({ fee: 2000, problem: { values: { min: 15000, short: 4000 } } });
  });
});
