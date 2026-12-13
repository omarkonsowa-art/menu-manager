import { useEffect, useRef, useState } from "react";
import type { Map as MapboxMap, Marker } from "mapbox-gl";
import type { Map as LeafletMap, Marker as LeafletMarker } from "leaflet";
import { lang, t } from "../i18n";

export interface LatLng {
  lat: number;
  lng: number;
}

/** Where the map opens before a branch has a pin: Alexandria. */
const START: LatLng = { lat: 31.22, lng: 29.95 };
/** Six decimals: about 10 cm, plenty for a door. */
export const roundCoord = (n: number) => Math.round(n * 1e6) / 1e6;
const round = roundCoord;

/** The free street map used without a Mapbox key (OpenStreetMap's tiles, which ask for light use and credit). */
const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_CREDIT = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';

/** The OpenStreetMap pin: a drop shape in the brand accent, so it reads the same in light and dark. */
const PIN_HTML = '<svg width="28" height="38" viewBox="0 0 28 38" aria-hidden="true"><path d="M14 1C7 1 1.5 6.4 1.5 13.3 1.5 22.6 14 37 14 37s12.5-14.4 12.5-23.7C26.5 6.4 21 1 14 1z" fill="var(--brand-accent, #D2643A)" stroke="#fff" stroke-width="2"/><circle cx="14" cy="13.5" r="4.6" fill="#fff"/></svg>';

/**
 * Searches a typed address on OpenStreetMap (Nominatim) from the browser, for when there's no Mapbox
 * key on the server. One search per click, as Nominatim's usage policy asks; null when nothing matches.
 */
export async function searchOpenStreetMap(address: string, language: string): Promise<{ lat: number; lng: number; address: string } | null> {
  const q = new URLSearchParams({ q: address, format: "jsonv2", limit: "1", "accept-language": language });
  const res = await fetch(`https://nominatim.openstreetmap.org/search?${q}`, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(t("The address search isn't answering. Place the pin on the map yourself."));
  const hits = (await res.json()) as { lat?: string; lon?: string; display_name?: string }[];
  const hit = hits[0];
  const lat = Number(hit?.lat);
  const lng = Number(hit?.lon);
  if (!hit || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng, address: hit.display_name ?? address };
}

/**
 * A street map with one pin: click the map or drag the pin to move it. Mapbox when there's a map key
 * (like the Dispatcher Console's map); otherwise OpenStreetMap, which is free and needs no key.
 */
export function PinMap({ token, pin, onPin, start = START, label, height = 280 }: { token: string | null; pin: LatLng | null; onPin: (p: LatLng) => void; start?: LatLng; label: string; height?: number }) {
  return token ? <MapboxPinMap token={token} pin={pin} onPin={onPin} start={start} label={label} height={height} /> : <OsmPinMap pin={pin} onPin={onPin} start={start} label={label} height={height} />;
}

function MapboxPinMap({ token, pin, onPin, start, label, height }: { token: string; pin: LatLng | null; onPin: (p: LatLng) => void; start: LatLng; label: string; height: number }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MapboxMap | null>(null);
  const marker = useRef<Marker | null>(null);
  const place = useRef(onPin);
  place.current = onPin;
  // The pin as it is now: the map loads asynchronously, and the pin can change (or go) meanwhile.
  const latest = useRef(pin);
  latest.current = pin;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    (async () => {
      const [{ default: mapboxgl }] = await Promise.all([import("mapbox-gl"), import("mapbox-gl/dist/mapbox-gl.css")]);
      if (gone || !box.current) return;
      const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
      const pin = latest.current;
      const at = pin ?? start;
      const m = new mapboxgl.Map({ container: box.current, accessToken: token, style: dark ? "mapbox://styles/mapbox/dark-v11" : "mapbox://styles/mapbox/streets-v12", language: lang(), center: [at.lng, at.lat], zoom: pin ? 16 : start === START ? 11 : 13, dragRotate: false, pitchWithRotate: false });
      m.touchZoomRotate.disableRotation();
      m.on("error", () => !m.loaded() && setFailed(true));
      const mk = new mapboxgl.Marker({ draggable: true });
      if (pin) mk.setLngLat([pin.lng, pin.lat]).addTo(m);
      mk.on("dragend", () => {
        const p = mk.getLngLat();
        place.current({ lat: round(p.lat), lng: round(p.lng) });
      });
      m.on("click", (e) => {
        mk.setLngLat(e.lngLat).addTo(m);
        place.current({ lat: round(e.lngLat.lat), lng: round(e.lngLat.lng) });
      });
      map.current = m;
      marker.current = mk;
    })().catch(() => setFailed(true));
    return () => {
      gone = true;
      map.current?.remove();
      map.current = null;
    };
    // The map is made once; later pins move it below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // A pin from address search or typed coordinates: move the marker there and show it.
  useEffect(() => {
    const m = map.current;
    const mk = marker.current;
    if (!m || !mk) return;
    if (!pin) return void mk.remove();
    const now = mk.getLngLat();
    if (now && round(now.lat) === pin.lat && round(now.lng) === pin.lng) return;
    mk.setLngLat([pin.lng, pin.lat]).addTo(m);
    m.easeTo({ center: [pin.lng, pin.lat], zoom: Math.max(m.getZoom(), 16), duration: 300 });
  }, [pin]);

  if (failed) return <p className="muted small">{t("The map didn't load. Type the pin's latitude and longitude instead.")}</p>;
  return <div ref={box} style={{ height, borderRadius: 8, overflow: "hidden" }} aria-label={label} />;
}

/** The same map on OpenStreetMap with Leaflet, loaded only when it's needed. */
function OsmPinMap({ pin, onPin, start, label, height }: { pin: LatLng | null; onPin: (p: LatLng) => void; start: LatLng; label: string; height: number }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const marker = useRef<LeafletMarker | null>(null);
  const place = useRef(onPin);
  place.current = onPin;
  const latest = useRef(pin);
  latest.current = pin;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    (async () => {
      const [L] = await Promise.all([import("leaflet"), import("leaflet/dist/leaflet.css")]);
      if (gone || !box.current) return;
      const pin = latest.current;
      const at = pin ?? start;
      const m = L.map(box.current, { center: [at.lat, at.lng], zoom: pin ? 17 : start === START ? 11 : 13, zoomControl: true, attributionControl: true });
      m.attributionControl.setPrefix(false);
      let loaded = false;
      L.tileLayer(OSM_TILES, { maxZoom: 19, attribution: OSM_CREDIT })
        .on("tileload", () => (loaded = true))
        .on("tileerror", () => !loaded && setFailed(true))
        .addTo(m);
      const icon = L.divIcon({ className: "map-pin", html: PIN_HTML, iconSize: [28, 38], iconAnchor: [14, 37] });
      const mk = L.marker([at.lat, at.lng], { draggable: true, icon, keyboard: false });
      if (pin) mk.addTo(m);
      mk.on("dragend", () => {
        const p = mk.getLatLng();
        place.current({ lat: round(p.lat), lng: round(p.lng) });
      });
      m.on("click", (e) => {
        mk.setLatLng(e.latlng).addTo(m);
        place.current({ lat: round(e.latlng.lat), lng: round(e.latlng.lng) });
      });
      map.current = m;
      marker.current = mk;
      // The dialog may still be sizing itself when the map is made.
      requestAnimationFrame(() => !gone && m.invalidateSize());
    })().catch(() => setFailed(true));
    return () => {
      gone = true;
      map.current?.remove();
      map.current = null;
      marker.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const m = map.current;
    const mk = marker.current;
    if (!m || !mk) return;
    if (!pin) return void mk.remove();
    const now = mk.getLatLng();
    if (m.hasLayer(mk) && round(now.lat) === pin.lat && round(now.lng) === pin.lng) return;
    mk.setLatLng([pin.lat, pin.lng]).addTo(m);
    m.setView([pin.lat, pin.lng], Math.max(m.getZoom(), 17));
  }, [pin]);

  if (failed) return <p className="muted small">{t("The map didn't load. Type the pin's latitude and longitude instead.")}</p>;
  // Leaflet lays its controls out left-to-right; the page around it can still be Arabic.
  return <div ref={box} dir="ltr" className="pin-map" style={{ height, borderRadius: 8, overflow: "hidden" }} aria-label={label} />;
}
