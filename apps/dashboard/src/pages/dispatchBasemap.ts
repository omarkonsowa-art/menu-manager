/*
 * The street map under the Dispatcher Console's map layer. One small seam so the provider can change
 * without touching the console: Mapbox today (vault Decisions log, 2026-10-26). Without a public
 * token there is no basemap and the console keeps its own to-scale plot.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

/** A street map drawn in a container, which the console's markers sit on top of. */
export interface Basemap {
  /** Where a point falls in the container, in pixels from its top left. */
  project(p: LatLng): { x: number; y: number };
  /** Frames these points, with room around them. */
  fit(points: LatLng[]): void;
  /** Called after every pan, zoom or resize, so markers can follow. */
  onMove(cb: () => void): void;
  destroy(): void;
}

/** What GET /dispatch/branches/:id/map answers. */
export interface MapSetup {
  provider: string;
  browserKey: string | null;
}

/** Light or dark streets, following the dashboard's colour scheme. */
const STYLE = { light: "mapbox://styles/mapbox/light-v11", dark: "mapbox://styles/mapbox/dark-v11" };
const PADDING = 48;

async function mapbox(container: HTMLElement, token: string, language: string): Promise<Basemap> {
  // Loaded only when a token exists, so the console stays light without one.
  const [{ default: mapboxgl }] = await Promise.all([import("mapbox-gl"), import("mapbox-gl/dist/mapbox-gl.css")]);
  const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const map = new mapboxgl.Map({
    container,
    accessToken: token,
    style: dark ? STYLE.dark : STYLE.light,
    language,
    attributionControl: true,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    center: [29.95, 31.22],
    zoom: 11,
  });
  map.touchZoomRotate.disableRotation();
  // A bad token or no network fails before "load"; the console then keeps its plain plot.
  await new Promise<void>((resolve, reject) => {
    if (map.loaded()) return resolve();
    map.once("load", () => resolve());
    map.once("error", (e) => {
      if (map.loaded()) return;
      map.remove();
      reject(e.error ?? new Error("The street map didn't load"));
    });
  });
  return {
    project: (p) => map.project([p.lng, p.lat]),
    fit(points) {
      if (!points.length) return;
      if (points.length === 1) return void map.jumpTo({ center: [points[0]!.lng, points[0]!.lat], zoom: 14 });
      const lngs = points.map((p) => p.lng);
      const lats = points.map((p) => p.lat);
      map.fitBounds(
        [
          [Math.min(...lngs), Math.min(...lats)],
          [Math.max(...lngs), Math.max(...lats)],
        ],
        { padding: PADDING, maxZoom: 15, duration: 0 },
      );
    },
    onMove: (cb) => void map.on("move", cb).on("resize", cb),
    destroy: () => map.remove(),
  };
}

/** The basemap for this setup, or null when there's none to draw (no token, or a provider this console doesn't know). */
export async function loadBasemap(setup: MapSetup, container: HTMLElement, language: string): Promise<Basemap | null> {
  if (!setup.browserKey) return null;
  if (setup.provider === "mapbox") return mapbox(container, setup.browserKey, language);
  return null;
}
