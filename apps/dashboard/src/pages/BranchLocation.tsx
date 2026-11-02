import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Map as MapboxMap, Marker } from "mapbox-gl";
import { api, type Branch } from "../api";
import { Notice, useAction } from "../ui";
import { lang, nm, t, tn } from "../i18n";

interface LatLng {
  lat: number;
  lng: number;
}

/** What GET /branches/:id/location answers. */
interface BranchLocation {
  address: string | null;
  lat: number | null;
  lng: number | null;
  /** Other branches pinned at the same site; moving the pin moves them too. */
  sharedWith: number;
  /** Mapbox public token for drawing the pin, or null (then lat and lng are typed in). */
  mapKey: string | null;
}

/** Where the map opens before a branch has a pin: Alexandria. */
const START: LatLng = { lat: 31.22, lng: 29.95 };
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * A street map with one pin: click the map or drag the pin to move it. Loaded only with a map key,
 * like the Dispatcher Console's map.
 */
function PinMap({ token, pin, onPin }: { token: string; pin: LatLng | null; onPin: (p: LatLng) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MapboxMap | null>(null);
  const marker = useRef<Marker | null>(null);
  const place = useRef(onPin);
  place.current = onPin;
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    (async () => {
      const [{ default: mapboxgl }] = await Promise.all([import("mapbox-gl"), import("mapbox-gl/dist/mapbox-gl.css")]);
      if (gone || !box.current) return;
      const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
      const at = pin ?? START;
      const m = new mapboxgl.Map({ container: box.current, accessToken: token, style: dark ? "mapbox://styles/mapbox/dark-v11" : "mapbox://styles/mapbox/streets-v12", language: lang(), center: [at.lng, at.lat], zoom: pin ? 16 : 11, dragRotate: false, pitchWithRotate: false });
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
    if (!m || !mk || !pin) return;
    const now = mk.getLngLat();
    if (now && round(now.lat) === pin.lat && round(now.lng) === pin.lng) return;
    mk.setLngLat([pin.lng, pin.lat]).addTo(m);
    m.easeTo({ center: [pin.lng, pin.lat], zoom: Math.max(m.getZoom(), 16), duration: 300 });
  }, [pin]);

  if (failed) return <p className="muted small">{t("The map didn't load. Type the pin's latitude and longitude instead.")}</p>;
  return <div ref={box} style={{ height: 280, borderRadius: 8, overflow: "hidden" }} aria-label={t("Map: click to place the branch's pin")} />;
}

/**
 * The branch's address and pickup point, which Crumb Dispatch uses for its map, travel times,
 * recommendations, the driver's pickup stop and customer tracking.
 */
export function EditLocation({ branch, onClose, onDone }: { branch: Branch; onClose: () => void; onDone: () => void }) {
  const [loc, setLoc] = useState<BranchLocation | null>(null);
  const [address, setAddress] = useState("");
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const load = useAction();
  const search = useAction();
  const save = useAction();

  useEffect(() => {
    load.run(async () => {
      const l = await api<BranchLocation>("GET", `/branches/${branch.id}/location`);
      setLoc(l);
      setAddress(l.address ?? "");
      if (l.lat != null && l.lng != null) {
        setLat(String(l.lat));
        setLng(String(l.lng));
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branch.id]);

  const pin: LatLng | null = lat.trim() && lng.trim() && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) && Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180 ? { lat: Number(lat), lng: Number(lng) } : null;
  // Bumped on every pin change, so an address search that answers after the pin moved doesn't move it back.
  const moves = useRef(0);
  const setPin = (p: LatLng) => {
    moves.current++;
    setLat(String(p.lat));
    setLng(String(p.lng));
  };

  const find = async () => {
    setSearchNote(null);
    const asked = moves.current;
    const r = await search.run(() => api<{ result: { lat: number; lng: number; address: string } | null }>("POST", `/branches/${branch.id}/location/search`, { address: address.trim(), language: lang() }));
    if (!r || moves.current !== asked) return;
    if (!r.result) return setSearchNote(t("No match for that address. Place the pin on the map yourself."));
    setPin({ lat: round(r.result.lat), lng: round(r.result.lng) });
    setSearchNote(t("Found {address}. Check the pin is on the branch's door and drag it if not.", { address: r.result.address }));
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!pin) return;
    if (await save.run(() => api("PUT", `/branches/${branch.id}/location`, { address: address.trim() || null, lat: pin.lat, lng: pin.lng }))) onDone();
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("Branch location")}>
        <h2>{t("Location of {branch}", { branch: nm(branch) })}</h2>
        <p className="muted small">{t("Where drivers pick up orders. Crumb Dispatch uses it for the map, travel times and customer tracking.")}</p>
        <Notice kind="error">{load.error}</Notice>
        {loc && (
          <>
            <label>
              {t("Address")}
              <div style={{ display: "flex", gap: 8 }}>
                <input value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} placeholder="14 Syria St, Roushdy, Alexandria" style={{ flex: 1 }} />
                {loc.mapKey && (
                  <button type="button" className="ghost" disabled={search.busy || !address.trim()} onClick={find}>
                    {t("Find on map")}
                  </button>
                )}
              </div>
            </label>
            <Notice kind="error">{search.error}</Notice>
            {searchNote && <p className="muted small">{searchNote}</p>}
            {loc.mapKey && <PinMap token={loc.mapKey} pin={pin} onPin={setPin} />}
            <div className="grid-2">
              <label>
                {t("Latitude")}
                <input dir="ltr" inputMode="decimal" value={lat} onChange={(e) => (moves.current++, setLat(e.target.value))} placeholder="31.2286" />
              </label>
              <label>
                {t("Longitude")}
                <input dir="ltr" inputMode="decimal" value={lng} onChange={(e) => (moves.current++, setLng(e.target.value))} placeholder="29.9617" />
              </label>
            </div>
            {loc.sharedWith > 0 && <p className="muted small">{tn(loc.sharedWith, "One other branch shares this location and moves with it.", "{n} other branches share this location and move with it.")}</p>}
          </>
        )}
        <Notice kind="error">{save.error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={save.busy || !pin}>
            {t("Save")}
          </button>
        </div>
      </form>
    </div>
  );
}
