import type { Geocode, LatLng, MapsProvider, Route, Travel, Vehicle } from "@crumb/dispatch";
import { MapsError } from "./dispatch-maps";

/**
 * Mapbox for Crumb Dispatch: the Matrix API for travel matrices (the per-order snapshot), the
 * Directions API for a route through ordered stops, and the Geocoding API (v6) for written
 * addresses. Stops are never reordered here; sequencing is Crumb's own.
 *
 * Geocoding asks for Mapbox's "permanent" results: a dispatcher's pick becomes the customer's
 * stored drop-off point, and Mapbox's terms allow storing only permanent results.
 *
 * MAPBOX_TOKEN is a secret server token (`wrangler secret put`), never in the repository.
 */

const API = "https://api.mapbox.com";

/** Coordinates one Matrix request may carry: 10 with live traffic, 25 without. */
const MATRIX_COORDS = { traffic: 10, road: 25 } as const;
/** Directions takes at most 25 waypoints; a run never comes close. */
export const MAPBOX_MAX_ROUTE_STOPS = 25;

const profileOf = (v: Vehicle, traffic: boolean) => (v === "bicycle" ? "cycling" : v === "on_foot" ? "walking" : traffic ? "driving-traffic" : "driving");
const coords = (points: LatLng[]) => points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(";");

export function mapboxMaps(token: string, fetchImpl: typeof fetch = (input, init) => fetch(input, init)): MapsProvider {
  const get = async (path: string, query: Record<string, string>): Promise<{ code?: string } & Record<string, unknown>> => {
    const res = await fetchImpl(`${API}${path}?${new URLSearchParams({ ...query, access_token: token })}`);
    // The token is in the URL, so errors never quote it.
    if (!res.ok) throw new MapsError(`Mapbox answered ${res.status}`, res.status);
    const body = (await res.json()) as { code?: string } & Record<string, unknown>;
    if (body.code !== "Ok" && body.code !== "NoRoute") throw new MapsError(`Mapbox answered ${body.code}`, 502);
    return body;
  };

  return {
    name: "mapbox",

    async travelMatrix(origins, destinations, vehicle, opts = {}) {
      const live = opts.traffic !== false && profileOf(vehicle, true) === "driving-traffic";
      const profile = profileOf(vehicle, live);
      const perCall = (live ? MATRIX_COORDS.traffic : MATRIX_COORDS.road) - 1;
      const out: (Travel | null)[][] = origins.map(() => destinations.map(() => null));
      // One origin per request with up to perCall destinations, so each request stays under the coordinate cap.
      for (const [i, origin] of origins.entries()) {
        for (let from = 0; from < destinations.length; from += perCall) {
          const chunk = destinations.slice(from, from + perCall);
          const body = (await get(`/directions-matrix/v1/mapbox/${profile}/${coords([origin, ...chunk])}`, {
            sources: "0",
            destinations: chunk.map((_, k) => String(k + 1)).join(";"),
            annotations: "duration,distance",
          })) as { durations?: (number | null)[][]; distances?: (number | null)[][] };
          chunk.forEach((_, k) => {
            const seconds = body.durations?.[0]?.[k];
            if (typeof seconds !== "number") return;
            out[i]![from + k] = { seconds: Math.round(seconds), meters: Math.round(body.distances?.[0]?.[k] ?? 0), source: live ? "traffic" : "road" };
          });
        }
      }
      return out;
    },

    async route(stops, vehicle): Promise<Route | null> {
      if (stops.length < 2) return null;
      if (stops.length > MAPBOX_MAX_ROUTE_STOPS) throw new MapsError(`A route can have at most ${MAPBOX_MAX_ROUTE_STOPS} stops`, 400);
      const live = profileOf(vehicle, true) === "driving-traffic";
      const body = (await get(`/directions/v5/mapbox/${profileOf(vehicle, live)}/${coords(stops)}`, { overview: "full", geometries: "polyline" })) as {
        routes?: { duration?: number; distance?: number; geometry?: string; legs?: { duration?: number; distance?: number }[] }[];
      };
      const r = body.routes?.[0];
      if (!r || typeof r.duration !== "number") return null;
      return {
        seconds: Math.round(r.duration),
        meters: Math.round(r.distance ?? 0),
        source: live ? "traffic" : "road",
        // Mapbox's "polyline" geometry is the same precision-5 encoding as Google's.
        polyline: typeof r.geometry === "string" ? r.geometry : null,
        legs: (r.legs ?? []).map((l) => ({ seconds: Math.round(l.duration ?? 0), meters: Math.round(l.distance ?? 0) })),
      };
    },

    async geocode(address, opts = {}): Promise<Geocode | null> {
      const q = new URLSearchParams({ q: address, limit: "1", permanent: "true", access_token: token });
      // Our region is an ISO country code ("eg"), which is what Mapbox's country filter takes.
      if (opts.region) q.set("country", opts.region.slice(0, 2).toLowerCase());
      if (opts.language) q.set("language", opts.language);
      const res = await fetchImpl(`${API}/search/geocode/v6/forward?${q}`);
      if (!res.ok) throw new MapsError(`Mapbox Geocoding answered ${res.status}`, res.status);
      const body = (await res.json()) as { features?: { geometry?: { coordinates?: unknown[] }; properties?: { full_address?: string; name?: string } }[] };
      const hit = body.features?.[0];
      const [lng, lat] = hit?.geometry?.coordinates ?? [];
      if (typeof lat !== "number" || typeof lng !== "number") return null;
      return { lat, lng, address: hit?.properties?.full_address ?? hit?.properties?.name ?? address };
    },
  };
}
