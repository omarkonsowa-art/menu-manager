import { describe, expect, it } from "vitest";
import { blankZone, byPriority, circleRing, draftOf, zoneBody, zoneRing, type DeliveryZone } from "../apps/dashboard/src/pages/dispatchZones";
import { haversineMeters } from "@crumb/dispatch";

/** The console's delivery zones page: the form to and from the API, and zone outlines for the map. */
const zone = (o: Partial<DeliveryZone> = {}): DeliveryZone => ({ id: "dzn_a", branchId: "brn_a", nameEn: "Roushdy", nameAr: "رشدي", kind: "radius", radiusM: 3500, polygon: null, deliveryFee: 1550, minOrder: 10000, freeOver: null, sort: 0, active: true, version: 2, ...o });

describe("delivery zones page", () => {
  it("round-trips a zone through the form in pounds and km", () => {
    const d = draftOf(zone());
    expect(d).toMatchObject({ radiusKm: "3.5", fee: "15.50", minOrder: "100", freeOver: "" });
    expect(zoneBody(d)).toEqual({ body: { nameEn: "Roushdy", nameAr: "رشدي", kind: "radius", radiusM: 3500, polygon: null, deliveryFee: 1550, minOrder: 10000, freeOver: null, sort: 0, active: true, version: 2 } });
  });

  it("says what is missing before sending", () => {
    const d = { ...blankZone("radius"), nameEn: "A", nameAr: "أ" };
    expect(zoneBody(d)).toEqual({ problem: "Enter the delivery fee (0 for free delivery)" });
    expect(zoneBody({ ...d, fee: "0" })).toMatchObject({ body: { deliveryFee: 0, minOrder: 0, radiusM: 3000 } });
    expect(zoneBody({ ...d, fee: "10", radiusKm: "80" })).toEqual({ problem: "The radius must be between 0.1 and 50 km" });
    expect(zoneBody({ ...d, fee: "10", kind: "polygon" })).toEqual({ problem: "Click at least 3 points on the map to draw the zone" });
    expect(zoneBody({ ...d, fee: "10", minOrder: "abc" })).toEqual({ problem: "The minimum order isn't a valid amount" });
    expect(zoneBody({ ...d, nameAr: " " })).toEqual({ problem: "Give the zone a name in English and Arabic" });
  });

  it("draws circles at the right size and closes drawn areas", () => {
    const c = { lat: 31.22, lng: 29.95 };
    const ring = circleRing(c, 3000);
    expect(ring[0]).toEqual(ring[ring.length - 1]);
    for (const [lng, lat] of ring) expect(Math.abs(haversineMeters(c, { lat, lng }) - 3000)).toBeLessThan(30);
    expect(zoneRing(zone(), null)).toBeNull();
    const square = [{ lat: 31.2, lng: 29.9 }, { lat: 31.2, lng: 30 }, { lat: 31.25, lng: 30 }];
    expect(zoneRing(zone({ kind: "polygon", polygon: square }), null)).toEqual([[29.9, 31.2], [30, 31.2], [30, 31.25], [29.9, 31.2]]);
  });

  it("lists zones in the order the API tries them", () => {
    const zones = [zone({ id: "dzn_far", radiusM: 8000 }), zone({ id: "dzn_area", kind: "polygon", radiusM: null, sort: 1 }), zone({ id: "dzn_near", radiusM: 3000 })];
    expect([...zones].sort(byPriority).map((z) => z.id)).toEqual(["dzn_near", "dzn_far", "dzn_area"]);
  });
});
