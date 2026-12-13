import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, type Branch } from "../api";
import { Notice, useAction } from "../ui";
import { lang, nm, t, tn } from "../i18n";
import { PinMap, roundCoord as round, searchOpenStreetMap, type LatLng } from "./PinMap";

/** What GET /branches/:id/location answers. */
interface BranchLocation {
  address: string | null;
  lat: number | null;
  lng: number | null;
  /** Other branches pinned at the same site; moving the pin moves them too. */
  sharedWith: number;
  /** Mapbox public token for drawing the pin, or null (then the map is OpenStreetMap's). */
  mapKey: string | null;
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
  const [locating, setLocating] = useState(false);
  const [hereError, setHereError] = useState<string | null>(null);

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
    const r = await search.run(async () =>
      loc?.mapKey
        ? api<{ result: { lat: number; lng: number; address: string } | null }>("POST", `/branches/${branch.id}/location/search`, { address: address.trim(), language: lang() })
        : { result: await searchOpenStreetMap(address.trim(), lang()) },
    );
    if (!r || moves.current !== asked) return;
    if (!r.result) return setSearchNote(t("No match for that address. Place the pin on the map yourself."));
    setPin({ lat: round(r.result.lat), lng: round(r.result.lng) });
    setSearchNote(t("Found {address}. Check the pin is on the branch's door and drag it if not.", { address: r.result.address }));
  };

  /** The device's own position: handy when standing at the branch with a phone. */
  const here = () => {
    setHereError(null);
    if (!navigator.geolocation) return setHereError(t("This device can't share its location. Place the pin on the map yourself."));
    setLocating(true);
    const asked = moves.current;
    navigator.geolocation.getCurrentPosition(
      (p) => {
        setLocating(false);
        if (moves.current !== asked) return;
        setPin({ lat: round(p.coords.latitude), lng: round(p.coords.longitude) });
        setSearchNote(t("Pinned where this device is. Check the pin is on the branch's door and drag it if not."));
      },
      () => {
        setLocating(false);
        setHereError(t("This device can't share its location. Place the pin on the map yourself."));
      },
      { enableHighAccuracy: true, timeout: 15000 },
    );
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
                <button type="button" className="ghost" disabled={search.busy || !address.trim()} onClick={find}>
                  {t("Find on map")}
                </button>
              </div>
            </label>
            <Notice kind="error">{search.error}</Notice>
            {searchNote && <p className="muted small">{searchNote}</p>}
            <p className="muted small">{t("Tap the map to drop the pin, then drag it onto the branch's door.")}</p>
            <PinMap token={loc.mapKey} pin={pin} onPin={setPin} label={t("Map: click to place the branch's pin")} />
            <div>
              <button type="button" className="ghost" disabled={locating} onClick={here}>
                {locating ? t("Finding this device…") : t("Use my current location")}
              </button>
            </div>
            <Notice kind="error">{hereError}</Notice>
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
