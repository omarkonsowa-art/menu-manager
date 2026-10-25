/**
 * Maps, travel times and geocoding behind one interface, so the recommender, sequencing, SLA and
 * customer ETAs never depend on a vendor. The API Worker plugs in Google Maps when its key is set
 * (apps/api/src/dispatch-maps.ts); without one, and whenever the provider fails, Dispatch falls back
 * to straightLineMaps so decisions still get made, marked as estimates.
 *
 * Sequencing stays Crumb's own deterministic logic: providers only answer "how long from A to B".
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export type Vehicle = "motorbike" | "car" | "bicycle" | "on_foot";

/**
 * "traffic": the provider's answer with live traffic. "road": the provider's road network without
 * traffic (billed at a lower rate). "estimate": straight-line distance at a typical speed.
 */
export type TravelSource = "traffic" | "road" | "estimate";

export interface MatrixOptions {
  /** Ask for live traffic (default true). Google bills traffic-aware answers at a higher rate. */
  traffic?: boolean;
}

export interface Travel {
  seconds: number;
  meters: number;
  source: TravelSource;
}

export interface RouteLeg {
  seconds: number;
  meters: number;
}

export interface Route extends Travel {
  /** One leg per hop, in the order given. */
  legs: RouteLeg[];
  /** Google encoded polyline for drawing the route; null for estimates. */
  polyline: string | null;
}

export interface Geocode extends LatLng {
  /** The provider's formatted address. */
  address: string;
}

export interface MapsProvider {
  readonly name: string;
  /** Travel time from every origin to every destination: result[origin][destination]; null where no route exists. */
  travelMatrix(origins: LatLng[], destinations: LatLng[], vehicle: Vehicle, opts?: MatrixOptions): Promise<(Travel | null)[][]>;
  /** One route through the stops in the order given (never reordered here). */
  route(stops: LatLng[], vehicle: Vehicle): Promise<Route | null>;
  /** Address text to a point; null when nothing matches. */
  geocode(address: string, opts?: { region?: string; language?: string }): Promise<Geocode | null>;
}

/** Typical city speeds in km/h, and how much longer roads are than the straight line. */
const SPEED_KMH: Record<Vehicle, number> = { motorbike: 25, car: 22, bicycle: 14, on_foot: 4.5 };
const ROAD_FACTOR = 1.35;

export const validLatLng = (p: unknown): p is LatLng =>
  !!p && typeof p === "object" && Number.isFinite((p as LatLng).lat) && Number.isFinite((p as LatLng).lng) && Math.abs((p as LatLng).lat) <= 90 && Math.abs((p as LatLng).lng) <= 180;

/** Great-circle distance in meters. */
export function haversineMeters(a: LatLng, b: LatLng): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Straight-line estimate: deterministic, free, and always available. */
export function estimateTravel(a: LatLng, b: LatLng, vehicle: Vehicle): Travel {
  const meters = Math.round(haversineMeters(a, b) * ROAD_FACTOR);
  return { meters, seconds: Math.round(meters / ((SPEED_KMH[vehicle] * 1000) / 3600)), source: "estimate" };
}

export const straightLineMaps: MapsProvider = {
  name: "estimate",
  async travelMatrix(origins, destinations, vehicle) {
    return origins.map((o) => destinations.map((d) => estimateTravel(o, d, vehicle)));
  },
  async route(stops, vehicle) {
    if (stops.length < 2) return null;
    const legs = stops.slice(1).map((s, i) => {
      const t = estimateTravel(stops[i]!, s, vehicle);
      return { seconds: t.seconds, meters: t.meters };
    });
    return { legs, polyline: null, source: "estimate", seconds: legs.reduce((n, l) => n + l.seconds, 0), meters: legs.reduce((n, l) => n + l.meters, 0) };
  },
  async geocode() {
    return null;
  },
};

/**
 * Uses `primary`, and the straight-line estimate whenever it throws or has no answer for a pair,
 * so a provider outage slows nothing down. `onError` is told about each failure.
 */
export function withFallback(primary: MapsProvider, onError: (err: unknown) => void = () => {}): MapsProvider {
  return {
    name: primary.name,
    async travelMatrix(origins, destinations, vehicle, opts) {
      const fallback = await straightLineMaps.travelMatrix(origins, destinations, vehicle);
      try {
        const got = await primary.travelMatrix(origins, destinations, vehicle, opts);
        return fallback.map((row, i) => row.map((est, j) => got[i]?.[j] ?? est));
      } catch (err) {
        onError(err);
        return fallback;
      }
    },
    async route(stops, vehicle) {
      try {
        return (await primary.route(stops, vehicle)) ?? (await straightLineMaps.route(stops, vehicle));
      } catch (err) {
        onError(err);
        return straightLineMaps.route(stops, vehicle);
      }
    },
    async geocode(address, opts) {
      try {
        return await primary.geocode(address, opts);
      } catch (err) {
        onError(err);
        return null;
      }
    },
  };
}
