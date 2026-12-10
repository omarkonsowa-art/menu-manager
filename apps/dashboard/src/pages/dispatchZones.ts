/*
 * The console's delivery zones page: what the API returns, the form's text fields to and from minor
 * units, and circles as polygons for the map. No React here, so it is tested on its own.
 */

/** Same as ui.tsx's: minor units to "15" or "15.50", and typed pounds back (null when empty, undefined when not an amount). */
const toPounds = (minor: number) => (minor / 100).toFixed(minor % 100 ? 2 : 0);
function parsePounds(text: string): number | null | undefined {
  const v = text.trim().replace(/,/g, "");
  if (!v) return null;
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return undefined;
  return Math.round(Number(v) * 100);
}

export interface LatLng {
  lat: number;
  lng: number;
}

/** What GET /dispatch/branches/:id/zones returns (apps/api/src/dispatch-zones.ts). */
export interface DeliveryZone {
  id: string;
  branchId: string;
  nameEn: string;
  nameAr: string;
  kind: "radius" | "polygon";
  radiusM: number | null;
  polygon: LatLng[] | null;
  deliveryFee: number;
  minOrder: number;
  freeOver: number | null;
  sort: number;
  active: boolean;
  version: number;
}

/** What GET /dispatch/delivery-quote returns. */
export interface DeliveryQuote {
  hasZones: boolean;
  deliverable: boolean;
  branchId: string | null;
  zone: { id: string; nameEn: string; nameAr: string } | null;
  deliveryFee: number | null;
  minOrder: number | null;
  shortBy: number;
  freeOver: number | null;
  distanceM: number | null;
}

/** The zone form as typed: money in pounds, radius in km. */
export interface ZoneDraft {
  id: string | null;
  version: number;
  nameEn: string;
  nameAr: string;
  kind: "radius" | "polygon";
  radiusKm: string;
  polygon: LatLng[];
  fee: string;
  minOrder: string;
  freeOver: string;
  sort: string;
  active: boolean;
}

export const blankZone = (kind: "radius" | "polygon", sort = 0): ZoneDraft => ({ id: null, version: 1, nameEn: "", nameAr: "", kind, radiusKm: "3", polygon: [], fee: "", minOrder: "", freeOver: "", sort: String(sort), active: true });

export const draftOf = (z: DeliveryZone): ZoneDraft => ({
  id: z.id,
  version: z.version,
  nameEn: z.nameEn,
  nameAr: z.nameAr,
  kind: z.kind,
  radiusKm: z.radiusM != null ? String(z.radiusM / 1000) : "3",
  polygon: z.polygon ?? [],
  fee: toPounds(z.deliveryFee),
  minOrder: z.minOrder ? toPounds(z.minOrder) : "",
  freeOver: z.freeOver != null ? toPounds(z.freeOver) : "",
  sort: String(z.sort),
  active: z.active,
});

/** The body to send, or the first problem to show (an English phrase for t()). */
export function zoneBody(d: ZoneDraft): { body: Record<string, unknown> } | { problem: string } {
  if (!d.nameEn.trim() || !d.nameAr.trim()) return { problem: "Give the zone a name in English and Arabic" };
  const km = Number(d.radiusKm.trim().replace(",", "."));
  if (d.kind === "radius" && (!Number.isFinite(km) || km < 0.1 || km > 50)) return { problem: "The radius must be between 0.1 and 50 km" };
  if (d.kind === "polygon" && d.polygon.length < 3) return { problem: "Click at least 3 points on the map to draw the zone" };
  const fee = parsePounds(d.fee);
  if (fee == null) return { problem: "Enter the delivery fee (0 for free delivery)" };
  const minOrder = parsePounds(d.minOrder);
  if (minOrder === undefined) return { problem: "The minimum order isn't a valid amount" };
  const freeOver = parsePounds(d.freeOver);
  if (freeOver === undefined) return { problem: "Free delivery over isn't a valid amount" };
  const sort = Number(d.sort.trim() || "0");
  if (!Number.isInteger(sort)) return { problem: "The order must be a whole number" };
  return {
    body: {
      nameEn: d.nameEn.trim(),
      nameAr: d.nameAr.trim(),
      kind: d.kind,
      radiusM: d.kind === "radius" ? Math.round(km * 1000) : null,
      polygon: d.kind === "polygon" ? d.polygon : null,
      deliveryFee: fee,
      minOrder: minOrder ?? 0,
      freeOver,
      sort,
      active: d.active,
      ...(d.id ? { version: d.version } : {}),
    },
  };
}

/** A circle on the map as a closed ring of [lng, lat] (GeoJSON order). Good to a few meters at city scale. */
export function circleRing(center: LatLng, radiusM: number, steps = 64): [number, number][] {
  const dLat = radiusM / 111_320;
  const dLng = radiusM / (111_320 * Math.cos((center.lat * Math.PI) / 180));
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const a = (i / steps) * 2 * Math.PI;
    ring.push([center.lng + dLng * Math.cos(a), center.lat + dLat * Math.sin(a)]);
  }
  return ring;
}

/** A zone's outline as a closed [lng, lat] ring, or null (a circle around a branch with no pin). */
export function zoneRing(z: Pick<DeliveryZone, "kind" | "radiusM" | "polygon">, branch: LatLng | null): [number, number][] | null {
  if (z.kind === "radius") return branch && z.radiusM ? circleRing(branch, z.radiusM) : null;
  if (!z.polygon || z.polygon.length < 3) return null;
  const ring = z.polygon.map((p) => [p.lng, p.lat] as [number, number]);
  return [...ring, ring[0]!];
}

/** Same order as the API tries them: sort, then drawn areas, then smaller circles. */
export const byPriority = (a: DeliveryZone, b: DeliveryZone) =>
  a.sort - b.sort || (a.kind === "radius" ? (a.radiusM ?? 0) : -1) - (b.kind === "radius" ? (b.radiusM ?? 0) : -1) || a.id.localeCompare(b.id);

/** Kilometres with at most one decimal, for "Circle, 3.5 km". */
export const km = (m: number) => String(Math.round(m / 100) / 10);
