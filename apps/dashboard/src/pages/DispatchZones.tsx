import { useEffect, useRef, useState, type FormEvent } from "react";
import { useParams } from "react-router";
import type { GeoJSONSource, Map as MapboxMap, Marker } from "mapbox-gl";
import { api, get } from "../api";
import { useConfirm } from "../Confirm";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { lang, nm, t, tn } from "../i18n";
import { Loading, money, Notice, useAction, useLoad } from "../ui";
import { adminUrl } from "../hosts";
import type { MapSetup } from "./dispatchBasemap";
import { blankZone, byPriority, draftOf, km, zoneBody, zoneRing, type DeliveryQuote, type DeliveryZone, type LatLng, type ZoneDraft } from "./dispatchZones";

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const START: LatLng = { lat: 31.22, lng: 29.95 };
const EMPTY = { type: "FeatureCollection" as const, features: [] };

type Ring = [number, number][];
type Geometry = { type: "Polygon"; coordinates: Ring[] } | { type: "LineString"; coordinates: number[][] } | { type: "Point"; coordinates: number[] };
type Feature = { type: "Feature"; properties: Record<string, unknown>; geometry: Geometry };

/**
 * The street map: saved zones shaded (switched-off ones dashed), the zone being edited in the accent
 * colour with its corners, the branch pin and the address being checked. Clicking the map either adds
 * a corner (while drawing) or checks that address.
 */
function ZoneMap({ token, branch, zones, draft, test, onClick }: { token: string; branch: LatLng | null; zones: { id: string; ring: Ring; active: boolean }[]; draft: { ring: Ring | null; corners: LatLng[] } | null; test: LatLng | null; onClick: (p: LatLng) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<MapboxMap | null>(null);
  const testMarker = useRef<Marker | null>(null);
  const click = useRef(onClick);
  click.current = onClick;
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let gone = false;
    (async () => {
      const [{ default: mapboxgl }] = await Promise.all([import("mapbox-gl"), import("mapbox-gl/dist/mapbox-gl.css")]);
      if (gone || !box.current) return;
      const dark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
      const at = branch ?? START;
      const m = new mapboxgl.Map({ container: box.current, accessToken: token, style: dark ? "mapbox://styles/mapbox/dark-v11" : "mapbox://styles/mapbox/streets-v12", language: lang(), center: [at.lng, at.lat], zoom: 12, dragRotate: false, pitchWithRotate: false });
      m.touchZoomRotate.disableRotation();
      m.on("error", () => !m.loaded() && setFailed(true));
      m.on("load", () => {
        m.addSource("zones", { type: "geojson", data: EMPTY });
        m.addSource("draft", { type: "geojson", data: EMPTY });
        m.addLayer({ id: "zones-fill", type: "fill", source: "zones", filter: ["==", ["get", "active"], true], paint: { "fill-color": "#3b7dd8", "fill-opacity": 0.12 } });
        // line-dasharray can't vary per feature, so switched-off zones get their own dashed layer.
        m.addLayer({ id: "zones-line", type: "line", source: "zones", filter: ["==", ["get", "active"], true], paint: { "line-color": "#3b7dd8", "line-width": 2 } });
        m.addLayer({ id: "zones-line-off", type: "line", source: "zones", filter: ["!=", ["get", "active"], true], paint: { "line-color": "#3b7dd8", "line-width": 2, "line-dasharray": [2, 2] } });
        m.addLayer({ id: "draft-fill", type: "fill", source: "draft", filter: ["==", ["geometry-type"], "Polygon"], paint: { "fill-color": "#e07a1f", "fill-opacity": 0.2 } });
        m.addLayer({ id: "draft-line", type: "line", source: "draft", filter: ["!=", ["geometry-type"], "Point"], paint: { "line-color": "#e07a1f", "line-width": 2.5 } });
        m.addLayer({ id: "draft-corners", type: "circle", source: "draft", filter: ["==", ["geometry-type"], "Point"], paint: { "circle-radius": 5, "circle-color": "#e07a1f", "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });
        setReady(true);
      });
      if (branch) new mapboxgl.Marker({ color: "#222" }).setLngLat([branch.lng, branch.lat]).addTo(m);
      testMarker.current = new mapboxgl.Marker({ color: "#2e9e5b" });
      m.on("click", (e) => click.current({ lat: round(e.lngLat.lat), lng: round(e.lngLat.lng) }));
      map.current = m;
    })().catch(() => setFailed(true));
    return () => {
      gone = true;
      map.current?.remove();
      map.current = null;
    };
    // The map is made once per branch; zones and drawings update below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, branch?.lat, branch?.lng]);

  useEffect(() => {
    const m = map.current;
    if (!m || !ready) return;
    (m.getSource("zones") as GeoJSONSource).setData({ type: "FeatureCollection", features: zones.map((z) => ({ type: "Feature", properties: { id: z.id, active: z.active }, geometry: { type: "Polygon", coordinates: [z.ring] } })) });
    const features: Feature[] = [];
    if (draft?.ring) features.push({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [draft.ring] } });
    else if (draft && draft.corners.length === 2) features.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: draft.corners.map((p) => [p.lng, p.lat]) } });
    for (const p of draft?.corners ?? []) features.push({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [p.lng, p.lat] } });
    (m.getSource("draft") as GeoJSONSource).setData({ type: "FeatureCollection", features });
  }, [ready, zones, draft]);

  useEffect(() => {
    const m = map.current;
    const mk = testMarker.current;
    if (!m || !mk) return;
    if (test) mk.setLngLat([test.lng, test.lat]).addTo(m);
    else mk.remove();
  }, [test, ready]);

  if (failed) return <p className="muted small">{t("The map didn't load. Circles still work; drawn zones need the map.")}</p>;
  return <div ref={box} style={{ height: 420, borderRadius: 8, overflow: "hidden" }} aria-label={t("Delivery zones map")} />;
}

/** The zone form: names, shape, fee, minimum and free delivery. Drawn corners come from the map. */
function ZoneForm({ draft, setDraft, hasMap, hasPin, busy, error, onSave, onCancel }: { draft: ZoneDraft; setDraft: (d: ZoneDraft) => void; hasMap: boolean; hasPin: boolean; busy: boolean; error: string | null; onSave: () => void; onCancel: () => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  const set = (p: Partial<ZoneDraft>) => setDraft({ ...draft, ...p });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const r = zoneBody(draft);
    if ("problem" in r) return setProblem(t(r.problem));
    setProblem(null);
    onSave();
  };
  return (
    <form className="card stack" onSubmit={submit} aria-label={draft.id ? t("Edit zone") : t("New zone")}>
      <h2>{draft.id ? t("Edit zone") : t("New zone")}</h2>
      <div className="grid-2">
        <label>
          {t("Name in English")}
          <input value={draft.nameEn} maxLength={80} onChange={(e) => set({ nameEn: e.target.value })} placeholder="Roushdy 3 km" dir="ltr" />
        </label>
        <label>
          {t("Name in Arabic")}
          <input value={draft.nameAr} maxLength={80} onChange={(e) => set({ nameAr: e.target.value })} placeholder="رشدي 3 كم" dir="rtl" />
        </label>
      </div>
      <fieldset className="row inline">
        <legend>{t("Shape")}</legend>
        <label className="check">
          <input type="radio" name="kind" checked={draft.kind === "radius"} onChange={() => set({ kind: "radius" })} />
          {t("Circle around the branch")}
        </label>
        <label className="check">
          <input type="radio" name="kind" checked={draft.kind === "polygon"} disabled={!hasMap} onChange={() => set({ kind: "polygon" })} />
          {t("Draw on the map")}
        </label>
      </fieldset>
      {draft.kind === "radius" ? (
        <>
          <label>
            {t("Radius (km)")}
            <input dir="ltr" inputMode="decimal" value={draft.radiusKm} onChange={(e) => set({ radiusKm: e.target.value })} style={{ maxWidth: 140 }} />
          </label>
          {!hasPin && <Notice kind="warning">{t("This branch has no pin yet, so a circle covers nothing. Pin the branch on the Branches page first.")}</Notice>}
        </>
      ) : (
        <div className="row inline">
          <span className="muted small">{tn(draft.polygon.length, "One corner. Click the map to add more.", "{n} corners. Click the map to add more.")}</span>
          <button type="button" className="ghost small-button" disabled={!draft.polygon.length} onClick={() => set({ polygon: draft.polygon.slice(0, -1) })}>
            {t("Undo last corner")}
          </button>
          <button type="button" className="ghost small-button" disabled={!draft.polygon.length} onClick={() => set({ polygon: [] })}>
            {t("Clear")}
          </button>
        </div>
      )}
      <div className="grid-2">
        <label>
          {t("Delivery fee (EGP)")}
          <input dir="ltr" inputMode="decimal" value={draft.fee} onChange={(e) => set({ fee: e.target.value })} placeholder="15" />
        </label>
        <label>
          {t("Minimum order (EGP)")}
          <input dir="ltr" inputMode="decimal" value={draft.minOrder} onChange={(e) => set({ minOrder: e.target.value })} placeholder={t("None")} />
        </label>
        <label>
          {t("Free delivery over (EGP)")}
          <input dir="ltr" inputMode="decimal" value={draft.freeOver} onChange={(e) => set({ freeOver: e.target.value })} placeholder={t("Never")} />
        </label>
        <label>
          {t("Order when zones overlap")}
          <input dir="ltr" inputMode="numeric" value={draft.sort} onChange={(e) => set({ sort: e.target.value })} style={{ maxWidth: 100 }} />
          <span className="muted small block">{t("Lower is used first. Leave 0 and smaller circles win.")}</span>
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={draft.active} onChange={(e) => set({ active: e.target.checked })} />
        {t("Delivering to this zone")}
      </label>
      <Notice kind="error">{problem ?? error}</Notice>
      <div className="row-end">
        <button type="button" className="ghost" onClick={onCancel}>
          {t("Cancel")}
        </button>
        <button className="primary" disabled={busy}>
          {t("Save zone")}
        </button>
      </div>
    </form>
  );
}

/** What checking an address on the map found. */
function QuoteResult({ quote }: { quote: DeliveryQuote }) {
  if (!quote.hasZones) return <Notice kind="warning">{t("No zones yet, so staff type the delivery fee on each order.")}</Notice>;
  if (!quote.deliverable) return <Notice kind="warning">{t("Outside every zone: this branch doesn't deliver here.")}</Notice>;
  return (
    <Notice kind="success">
      {t("{zone}: delivery {fee}", { zone: nm(quote.zone), fee: money(quote.deliveryFee) })}
      {quote.minOrder ? ` · ${t("minimum order {amount}", { amount: money(quote.minOrder) })}` : ""}
      {quote.freeOver != null ? ` · ${t("free over {amount}", { amount: money(quote.freeOver) })}` : ""}
      {quote.distanceM != null ? ` · ${t("{km} km from the branch", { km: km(quote.distanceM) })}` : ""}
    </Notice>
  );
}

/**
 * Where a branch delivers and what it costs (Mabroom plan, Milestone 2). Staff order entry and the
 * guest checkout take the fee and minimum from these zones.
 *
 * Two places show it: the dashboard sets zones up ("setup": add, edit, delete, needs
 * dispatch.policy.edit), and the Dispatcher Console only opens and closes them on the day
 * ("operate": needs dispatch.assign).
 */
export function DispatchZones({ mode }: { mode: "setup" | "operate" }) {
  const { branchId = "" } = useParams();
  const { branches } = useOrg();
  const { can } = useSession();
  const ask = useConfirm();
  const branch = branches.find((b) => b.id === branchId);
  const manage = mode === "setup" && can("dispatch.policy.edit");
  const operate = mode === "operate" && can("dispatch.assign");
  const { data, error, reload } = useLoad(async () => {
    const [zones, setup] = await Promise.all([get<DeliveryZone[]>(`/dispatch/branches/${branchId}/zones`), get<MapSetup>(`/dispatch/branches/${branchId}/map`).catch(() => null)]);
    return { zones: [...zones].sort(byPriority), setup };
  }, [branchId]);
  const [draft, setDraft] = useState<ZoneDraft | null>(null);
  const [test, setTest] = useState<LatLng | null>(null);
  const [quote, setQuote] = useState<DeliveryQuote | null>(null);
  const save = useAction();
  const action = useAction();
  const check = useAction();
  // Bumped per map click, so only the latest click's quote is shown.
  const checks = useRef(0);

  useEffect(() => {
    checks.current++;
    setDraft(null);
    setTest(null);
    setQuote(null);
  }, [branchId]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data || !branch) return <Loading />;
  const pin = data.setup?.branch ?? null;
  const token = data.setup?.browserKey ?? null;

  const checkAt = async (p: LatLng) => {
    const mine = ++checks.current;
    setTest(p);
    setQuote(null);
    const q = await check.run(() => get<DeliveryQuote>(`/dispatch/delivery-quote?branchId=${encodeURIComponent(branchId)}&lat=${p.lat}&lng=${p.lng}`));
    // A quote for an earlier click that answers late must not replace the latest one.
    if (q && mine === checks.current) setQuote(q);
  };

  const onMap = (p: LatLng) => {
    if (draft?.kind === "polygon") setDraft({ ...draft, polygon: [...draft.polygon, p] });
    else void checkAt(p);
  };

  const submit = async () => {
    if (!draft) return;
    const r = zoneBody(draft);
    if ("problem" in r) return;
    const done = await save.run(() => (draft.id ? api("PUT", `/dispatch/zones/${draft.id}`, r.body) : api("POST", `/dispatch/branches/${branchId}/zones`, r.body)));
    if (done === undefined) return;
    setDraft(null);
    await reload();
    if (test) await checkAt(test);
  };

  const toggle = async (z: DeliveryZone) => {
    if (mode === "operate") {
      if ((await action.run(() => api("POST", `/dispatch/zones/${z.id}/active`, { active: !z.active }))) !== undefined) await reload();
      return;
    }
    const r = zoneBody({ ...draftOf(z), active: !z.active });
    if ("problem" in r) return;
    if ((await action.run(() => api("PUT", `/dispatch/zones/${z.id}`, r.body))) !== undefined) await reload();
  };

  const remove = async (z: DeliveryZone) => {
    if (!(await ask({ title: t("Delete {zone}?", { zone: nm(z) }), body: t("Orders already taken keep the fee they were charged."), confirmLabel: t("Delete zone"), danger: true }))) return;
    if ((await action.run(() => api("DELETE", `/dispatch/zones/${z.id}`))) !== undefined) await reload();
  };

  const shown = data.zones.filter((z) => z.id !== draft?.id).flatMap((z) => {
    const ring = zoneRing(z, pin);
    return ring ? [{ id: z.id, ring, active: z.active }] : [];
  });
  const draftShape = draft
    ? { ring: zoneRing({ kind: draft.kind, radiusM: Math.round(Number(draft.radiusKm.replace(",", ".")) * 1000) || null, polygon: draft.polygon }, pin), corners: draft.kind === "polygon" ? draft.polygon : [] }
    : null;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{t("Delivery zones")}</h1>
          <p className="muted">{t("Where {branch} delivers, the delivery fee there and the smallest order it takes. Staff order entry and online orders use these.", { branch: nm(branch) })}</p>
        </div>
        {manage && !draft && (
          <div className="row-end inline">
            <button className="primary" onClick={() => setDraft(blankZone(pin || !token ? "radius" : "polygon", data.zones.length ? Math.max(...data.zones.map((z) => z.sort)) + 1 : 0))}>
              {t("Add zone")}
            </button>
          </div>
        )}
      </div>
      {mode === "operate" && (
        <p className="muted small">
          {t("Open or close zones here for the day. Zones are added and changed in the dashboard, under the branch.")}{" "}
          {can("dispatch.policy.edit") && <a href={adminUrl(`/branches/${encodeURIComponent(branchId)}/zones`)}>{t("Set up zones")}</a>}
        </p>
      )}
      {!pin && <Notice kind="warning">{t("{branch} has no pin on the map yet. Circles need it: set it under Branches, Location.", { branch: nm(branch) })}</Notice>}
      {token ? (
        <>
          <ZoneMap token={token} branch={pin} zones={shown} draft={draftShape} test={test} onClick={onMap} />
          <p className="muted small">{draft?.kind === "polygon" ? t("Click the map to add the zone's corners in order.") : t("Click the map to check what delivery costs at that address.")}</p>
        </>
      ) : (
        <p className="muted small">{t("Add a Mapbox key to see zones on a map and draw them. Circles work without one.")}</p>
      )}
      <Notice kind="error">{check.error}</Notice>
      {quote && test && !draft && <QuoteResult quote={quote} />}
      {draft && <ZoneForm draft={draft} setDraft={setDraft} hasMap={!!token} hasPin={!!pin} busy={save.busy} error={save.error} onSave={() => void submit()} onCancel={() => setDraft(null)} />}
      <Notice kind="error">{action.error}</Notice>
      {data.zones.length ? (
        <table className="table">
          <thead>
            <tr>
              <th>{t("Zone")}</th>
              <th>{t("Shape")}</th>
              <th className="num">{t("Delivery fee")}</th>
              <th className="num">{t("Minimum order")}</th>
              <th className="num">{t("Free over")}</th>
              {(manage || operate) && <th />}
            </tr>
          </thead>
          <tbody>
            {data.zones.map((z) => (
              <tr key={z.id} className={z.active ? undefined : "muted"}>
                <td>
                  {nm(z)} {!z.active && <span className="pill">{t("Not delivering")}</span>}
                </td>
                <td className="muted small">{z.kind === "radius" ? t("Circle, {km} km", { km: km(z.radiusM ?? 0) }) : tn(z.polygon?.length ?? 0, "Drawn area, one corner", "Drawn area, {n} corners")}</td>
                <td className="num">{money(z.deliveryFee)}</td>
                <td className="num">{z.minOrder ? money(z.minOrder) : t("None")}</td>
                <td className="num">{z.freeOver != null ? money(z.freeOver) : t("Never")}</td>
                {operate && (
                  <td>
                    <div className="row-end inline">
                      <button className="ghost small-button" disabled={action.busy} onClick={() => void toggle(z)}>
                        {z.active ? t("Close zone") : t("Open zone")}
                      </button>
                    </div>
                  </td>
                )}
                {manage && (
                  <td>
                    <div className="row-end inline">
                      <button className="ghost small-button" disabled={action.busy || !!draft} onClick={() => setDraft(draftOf(z))}>
                        {t("Edit")}
                      </button>
                      <button className="ghost small-button" disabled={action.busy || !!draft} onClick={() => void toggle(z)}>
                        {z.active ? t("Close zone") : t("Open zone")}
                      </button>
                      <button className="ghost small-button" disabled={action.busy || !!draft} onClick={() => void remove(z)}>
                        {t("Delete")}
                      </button>
                    </div>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !draft && <p className="muted">{manage ? t("No zones yet. Until you add one, staff type the delivery fee on each order.") : t("No zones yet. Staff type the delivery fee on each order. Zones are set up in the dashboard, under the branch.")}</p>
      )}
    </div>
  );
}
