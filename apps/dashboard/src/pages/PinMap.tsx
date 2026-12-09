import { useEffect, useRef, useState } from "react";
import type { Map as MapboxMap, Marker } from "mapbox-gl";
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

/**
 * A street map with one pin: click the map or drag the pin to move it. Loaded only with a map key,
 * like the Dispatcher Console's map.
 */
export function PinMap({ token, pin, onPin, start = START, label, height = 280 }: { token: string; pin: LatLng | null; onPin: (p: LatLng) => void; start?: LatLng; label: string; height?: number }) {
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
