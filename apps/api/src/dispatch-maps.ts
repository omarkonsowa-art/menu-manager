import { straightLineMaps, withFallback, type Geocode, type LatLng, type MapsProvider, type Route, type Travel, type Vehicle } from "@crumb/dispatch";

/**
 * Google Maps for Crumb Dispatch: the Routes API for travel times with live traffic (route matrix
 * and routes through ordered stops) and the Geocoding API for addresses. Waypoint order is never
 * optimized by Google; sequencing is Crumb's own.
 *
 * Keys (set with `wrangler secret put`, never in the repository):
 * - GOOGLE_MAPS_API_KEY: server key, restricted to the Routes and Geocoding APIs.
 * - GOOGLE_MAPS_BROWSER_KEY: Maps JavaScript key for the console map, restricted by HTTP referrer
 *   to the dashboard hosts. Browser keys are visible to the page by design.
 */

const ROUTES = "https://routes.googleapis.com";
const GEOCODE = "https://maps.googleapis.com/maps/api/geocode/json";

/** Google bills each origin × destination pair; one call never asks for more than this. */
export const MAX_MATRIX_ELEMENTS = 100;
/** Google allows 25 intermediate waypoints; a run never comes close. */
export const MAX_ROUTE_STOPS = 27;

const MODE: Record<Vehicle, string> = { motorbike: "DRIVE", car: "DRIVE", bicycle: "BICYCLE", on_foot: "WALK" };
const trafficAware = (v: Vehicle) => MODE[v] === "DRIVE";

const waypoint = (p: LatLng) => ({ location: { latLng: { latitude: p.lat, longitude: p.lng } } });
/** "123s" → 123. */
const secondsOf = (d: unknown) => (typeof d === "string" && /^\d+(\.\d+)?s$/.test(d) ? Math.round(parseFloat(d)) : null);

export class MapsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function googleMaps(apiKey: string, fetchImpl: typeof fetch = (input, init) => fetch(input, init)): MapsProvider {
  const post = async (path: string, fieldMask: string, body: unknown): Promise<unknown> => {
    const res = await fetchImpl(`${ROUTES}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey, "x-goog-fieldmask": fieldMask },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new MapsError(`Google Routes answered ${res.status}`, res.status);
    return res.json();
  };

  return {
    name: "google",

    async travelMatrix(origins, destinations, vehicle, opts = {}) {
      const traffic = opts.traffic !== false && trafficAware(vehicle);
      if (!origins.length || !destinations.length) return origins.map(() => []);
      if (origins.length * destinations.length > MAX_MATRIX_ELEMENTS) throw new MapsError(`Ask for at most ${MAX_MATRIX_ELEMENTS} pairs at a time`, 400);
      const elements = (await post("/distanceMatrix/v2:computeRouteMatrix", "originIndex,destinationIndex,duration,distanceMeters,condition", {
        origins: origins.map((p) => ({ waypoint: waypoint(p) })),
        destinations: destinations.map((p) => ({ waypoint: waypoint(p) })),
        travelMode: MODE[vehicle],
        ...(traffic ? { routingPreference: "TRAFFIC_AWARE" } : {}),
      })) as { originIndex?: number; destinationIndex?: number; duration?: string; distanceMeters?: number; condition?: string }[];
      const out: (Travel | null)[][] = origins.map(() => destinations.map(() => null));
      for (const e of Array.isArray(elements) ? elements : []) {
        const i = e.originIndex ?? 0;
        const j = e.destinationIndex ?? 0;
        const seconds = secondsOf(e.duration);
        if (e.condition !== "ROUTE_EXISTS" || seconds === null || !out[i] || j >= destinations.length) continue;
        out[i]![j] = { seconds, meters: e.distanceMeters ?? 0, source: traffic ? "traffic" : "road" };
      }
      return out;
    },

    async route(stops, vehicle): Promise<Route | null> {
      if (stops.length < 2) return null;
      if (stops.length > MAX_ROUTE_STOPS) throw new MapsError(`A route can have at most ${MAX_ROUTE_STOPS} stops`, 400);
      const res = (await post("/directions/v2:computeRoutes", "routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.legs.duration,routes.legs.distanceMeters", {
        origin: waypoint(stops[0]!),
        destination: waypoint(stops[stops.length - 1]!),
        intermediates: stops.slice(1, -1).map(waypoint),
        travelMode: MODE[vehicle],
        ...(trafficAware(vehicle) ? { routingPreference: "TRAFFIC_AWARE" } : {}),
        optimizeWaypointOrder: false,
      })) as { routes?: { duration?: string; distanceMeters?: number; polyline?: { encodedPolyline?: string }; legs?: { duration?: string; distanceMeters?: number }[] }[] };
      const r = res.routes?.[0];
      const seconds = secondsOf(r?.duration);
      if (!r || seconds === null) return null;
      return {
        seconds,
        meters: r.distanceMeters ?? 0,
        source: "traffic",
        polyline: r.polyline?.encodedPolyline ?? null,
        legs: (r.legs ?? []).map((l) => ({ seconds: secondsOf(l.duration) ?? 0, meters: l.distanceMeters ?? 0 })),
      };
    },

    async geocode(address, opts = {}): Promise<Geocode | null> {
      const q = new URLSearchParams({ address, key: apiKey });
      if (opts.region) q.set("region", opts.region);
      if (opts.language) q.set("language", opts.language);
      const res = await fetchImpl(`${GEOCODE}?${q}`);
      if (!res.ok) throw new MapsError(`Google Geocoding answered ${res.status}`, res.status);
      const body = (await res.json()) as { status?: string; results?: { formatted_address?: string; geometry?: { location?: { lat?: number; lng?: number } } }[] };
      if (body.status === "ZERO_RESULTS") return null;
      if (body.status !== "OK") throw new MapsError(`Google Geocoding answered ${body.status}`, 502);
      const hit = body.results?.[0];
      const loc = hit?.geometry?.location;
      if (typeof loc?.lat !== "number" || typeof loc.lng !== "number") return null;
      return { lat: loc.lat, lng: loc.lng, address: hit?.formatted_address ?? address };
    },
  };
}

export interface DispatchMaps {
  provider: MapsProvider;
  /** Maps JavaScript key for the console map; null draws no basemap. */
  browserKey: string | null;
}

/** Google when GOOGLE_MAPS_API_KEY is set (falling back to estimates on any failure), estimates otherwise. */
export function mapsFromEnv(env: Record<string, string | undefined>, fetchImpl?: typeof fetch): DispatchMaps {
  const key = env.GOOGLE_MAPS_API_KEY;
  return {
    provider: key ? withFallback(googleMaps(key, fetchImpl), (err) => console.warn("dispatch maps fell back to estimates:", (err as Error).message)) : straightLineMaps,
    browserKey: env.GOOGLE_MAPS_BROWSER_KEY || null,
  };
}
