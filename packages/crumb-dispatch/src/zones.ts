import { haversineMeters, validLatLng, type LatLng } from "./maps";

/*
 * Delivery zones: where a branch delivers, what delivery costs there and the smallest order it takes.
 * A zone is either a circle around the branch (radius in meters) or a polygon drawn on the map.
 * Pure rules only; the tables are dispatch.delivery_zones and the HTTP side is apps/api.
 *
 * Which zone wins when several cover the address: the branch's zones are tried in `sort` order (lowest
 * first), then smaller circles before bigger ones, so rings priced by distance (0-3 km, 3-6 km) work
 * with no sort set. Across branches, the nearest branch that covers the address wins.
 */

export const ZONE_KINDS = ["radius", "polygon"] as const;
export type ZoneKind = (typeof ZONE_KINDS)[number];

/** Largest circle and polygon we accept: a delivery zone, not a country. */
export const MAX_RADIUS_M = 50_000;
export const MAX_POLYGON_POINTS = 200;
/** Fees and minimums in minor units; 1,000,000 is 10,000 EGP, far above any delivery fee. */
export const MAX_ZONE_AMOUNT = 1_000_000;

export interface ZoneRules {
  kind: ZoneKind;
  /** Circle radius around the branch, for kind "radius". */
  radiusM: number | null;
  /** Corners in order, for kind "polygon" (closed automatically). */
  polygon: LatLng[] | null;
  /** Minor units. */
  deliveryFee: number;
  /** Smallest subtotal the zone takes, minor units; 0 means no minimum. */
  minOrder: number;
  /** Subtotal from which delivery is free, minor units; null means never free. */
  freeOver: number | null;
}

export interface Zone extends ZoneRules {
  id: string;
  branchId: string;
  nameEn: string;
  nameAr: string;
  sort: number;
  active: boolean;
}

/** Ray casting. Points exactly on an edge may fall either way; zones are drawn with a margin anyway. */
export function insidePolygon(p: LatLng, polygon: LatLng[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a.lat > p.lat !== b.lat > p.lat && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}

/** Whether the zone covers the point. A circle needs the branch's pin; without one it covers nothing. */
export function zoneCovers(zone: Pick<ZoneRules, "kind" | "radiusM" | "polygon">, p: LatLng, branch: LatLng | null): boolean {
  if (zone.kind === "radius") return !!branch && zone.radiusM != null && haversineMeters(branch, p) <= zone.radiusM;
  return !!zone.polygon && zone.polygon.length >= 3 && insidePolygon(p, zone.polygon);
}

const zoneOrder = (a: Zone, b: Zone) => a.sort - b.sort || (a.kind === "radius" ? (a.radiusM ?? 0) : -1) - (b.kind === "radius" ? (b.radiusM ?? 0) : -1) || a.id.localeCompare(b.id);

export interface ZoneMatch {
  zone: Zone;
  branchId: string;
  /** Straight line from the branch, when the branch has a pin. */
  distanceM: number | null;
}

/**
 * The zone that applies to a point. `branches` maps each candidate branch to its pin (null when the
 * branch has none). With one branch this is "does this branch deliver here, and for how much"; with
 * several it also picks the branch: the nearest one that covers the point.
 */
export function matchZone(zones: Zone[], branches: Map<string, LatLng | null>, p: LatLng): ZoneMatch | null {
  const matches: ZoneMatch[] = [];
  for (const [branchId, pin] of branches) {
    const zone = zones
      .filter((z) => z.active && z.branchId === branchId)
      .sort(zoneOrder)
      .find((z) => zoneCovers(z, p, pin));
    if (zone) matches.push({ zone, branchId, distanceM: pin ? Math.round(haversineMeters(pin, p)) : null });
  }
  matches.sort((a, b) => (a.distanceM ?? Infinity) - (b.distanceM ?? Infinity) || a.branchId.localeCompare(b.branchId));
  return matches[0] ?? null;
}

export interface DeliveryPrice {
  /** What the guest pays for delivery, minor units: 0 once the subtotal reaches freeOver. */
  deliveryFee: number;
  minOrder: number;
  /** How much more the subtotal needs to reach the minimum; 0 when it does or no subtotal was given. */
  shortBy: number;
}

/** The fee and minimum for a subtotal (minor units). Without a subtotal it is the zone's plain fee. */
export function priceDelivery(zone: Pick<ZoneRules, "deliveryFee" | "minOrder" | "freeOver">, subtotal?: number | null): DeliveryPrice {
  const free = subtotal != null && zone.freeOver != null && subtotal >= zone.freeOver;
  return { deliveryFee: free ? 0 : zone.deliveryFee, minOrder: zone.minOrder, shortBy: subtotal != null ? Math.max(0, zone.minOrder - subtotal) : 0 };
}

const amount = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_ZONE_AMOUNT;

/** Checks a zone's shape and money. Returns a message for the person, or null when it is fine. */
export function zoneProblem(z: Partial<ZoneRules>): string | null {
  if (!ZONE_KINDS.includes(z.kind as ZoneKind)) return "kind must be radius or polygon";
  if (z.kind === "radius") {
    if (!Number.isInteger(z.radiusM) || (z.radiusM as number) < 100 || (z.radiusM as number) > MAX_RADIUS_M) return `The radius must be whole meters between 100 and ${MAX_RADIUS_M}`;
  } else {
    if (!Array.isArray(z.polygon) || z.polygon.length < 3) return "Draw at least 3 points for the zone";
    if (z.polygon.length > MAX_POLYGON_POINTS) return `A zone can have up to ${MAX_POLYGON_POINTS} points`;
    if (!z.polygon.every(validLatLng)) return "Each point needs a valid lat and lng";
  }
  if (!amount(z.deliveryFee)) return "The delivery fee must be whole minor units, 0 or more";
  if (!amount(z.minOrder)) return "The minimum order must be whole minor units, 0 or more";
  if (z.freeOver != null && !amount(z.freeOver)) return "Free delivery over must be whole minor units, 0 or more";
  return null;
}
