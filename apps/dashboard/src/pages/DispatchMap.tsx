import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Popover, useStored } from "../ui";
import { lang, t } from "../i18n";
import { loadBasemap, type Basemap, type MapSetup } from "./dispatchBasemap";
import { withPositions, type Positions } from "./dispatchLive";
import { carrying, driverActivity, initials, mapDriverState, mapFocus, plot, type DispatchDriver, type DispatchTask, type DriverActivity, type MapPoints, type PlotPoint, type Selection } from "./dispatchModel";
import { orderRef } from "./DispatchQueue";
import { dropOn } from "./dispatchSearch";

/**
 * What each driver marker says (Omar, 2026-10-27 and 2026-11-02): what the driver is doing now, by a
 * colour of its own and an icon beside the initials, so the fleet reads at a glance. Green waiting at
 * the branch, violet on the way to collect, clay with orders on board, blue on the way back, grey on
 * break, amber dashed when the location is old.
 */
const ACTIVITY: Record<DriverActivity, { label: string; icon: string }> = {
  idle: { label: "Idle", icon: "M3.5 8.5l3 3 6-7" },
  picking_up: { label: "Picking up", icon: "M4 6.5h8l-.8 6.5H4.8zM6 6.5V5.2a2 2 0 0 1 4 0v1.3" },
  delivering: { label: "Delivering", icon: "M2.5 7.5L13.5 3 9 13.5 7.6 9z" },
  returning: { label: "Returning", icon: "M2.8 8.2L8 3.6l5.2 4.6M4.5 7v6h7V7" },
  on_break: { label: "On break", icon: "M6 4.5v7M10 4.5v7" },
  gps_stale: { label: "No recent location", icon: "M8 3.5v6M8 12.3v.2" },
  off: { label: "Off shift", icon: "M4 8h8" },
};

function ActivityIcon({ activity }: { activity: DriverActivity }) {
  return (
    <span className="ld-marker-icon" aria-hidden="true">
      <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d={ACTIVITY[activity].icon} />
      </svg>
    </span>
  );
}
/** The order the key lists them in. */
const KEY: DriverActivity[] = ["idle", "picking_up", "delivering", "returning", "on_break", "gps_stale"];

/** Why there are no drivers on the map: each means something different to a dispatcher. */
const EMPTY_FLEET = {
  no_drivers: "Add drivers to begin live fleet tracking.",
  none_on_shift: "No drivers are currently on shift.",
  waiting_for_location: "Waiting for driver location…",
} as const;


/** Typing in a field shouldn't move the map. */
const typing = (e: KeyboardEvent) => e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));

/**
 * The street map's controls: frame the whole fleet (also the M key), go to the branch, zoom, and
 * layers. Traffic is the one layer so far; delivery zones join it when branches have them. The
 * layer choice is remembered on this device.
 */
function MapControls({ map, all, home }: { map: Basemap; all: PlotPoint[]; home: PlotPoint | undefined }) {
  const [traffic, setTraffic] = useStored("crumb-dispatch:map-traffic", false);
  const fit = useRef(() => map.fit(all));
  fit.current = () => map.fit(all);
  useEffect(() => map.traffic(traffic), [map, traffic]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "m" || e.key === "M") && !e.metaKey && !e.ctrlKey && !e.altKey && !typing(e)) fit.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="ld-map-controls" role="toolbar" aria-label={t("Map controls")}>
      <button type="button" onClick={() => fit.current()} title={t("Fit everything (M)")} aria-label={t("Fit everything")}>
        <span aria-hidden="true">⤢</span>
      </button>
      {home && (
        <button type="button" onClick={() => map.centre(home)} title={t("Go to the branch")} aria-label={t("Go to the branch")}>
          <span aria-hidden="true">⌂</span>
        </button>
      )}
      <button type="button" onClick={() => map.zoomBy(1)} title={t("Zoom in")} aria-label={t("Zoom in")}>
        <span aria-hidden="true">+</span>
      </button>
      <button type="button" onClick={() => map.zoomBy(-1)} title={t("Zoom out")} aria-label={t("Zoom out")}>
        <span aria-hidden="true">−</span>
      </button>
      <Popover label={<span aria-hidden="true">≡</span>} title={t("Map layers")} className="ld-map-layers" align="end">
        {() => (
          <div className="ld-layer-menu">
            <p className="eyebrow menu-heading">{t("Map layers")}</p>
            <label className="check">
              <input type="checkbox" checked={traffic} onChange={(e) => setTraffic(e.target.checked)} /> {t("Traffic")}
            </label>
          </div>
        )}
      </Popover>
    </div>
  );
}

/**
 * The street map under the layer, when the maps setup has one. Frames everything once per branch;
 * after that the dispatcher pans and zooms, and `moved` changes so markers follow.
 */
function useBasemap(setup: MapSetup | null, branchId: string, points: PlotPoint[]) {
  const box = useRef<HTMLDivElement>(null);
  const [basemap, setBasemap] = useState<Basemap | null>(null);
  const [moved, setMoved] = useState(0);
  const framed = useRef<string | null>(null);
  const language = lang();
  useEffect(() => {
    if (!setup?.browserKey || !box.current) return;
    let gone = false;
    let made: Basemap | null = null;
    loadBasemap(setup, box.current, language)
      .then((b) => {
        if (gone) return b?.destroy();
        made = b;
        b?.onMove(() => setMoved((n) => n + 1));
        setBasemap(b);
      })
      // No WebGL, a blocked token or no network: the plain plot stands in.
      .catch(() => setBasemap(null));
    return () => {
      gone = true;
      made?.destroy();
      setBasemap(null);
      framed.current = null;
    };
  }, [setup?.provider, setup?.browserKey, language]);
  useEffect(() => {
    if (!basemap || framed.current === branchId || !points.length) return;
    framed.current = branchId;
    basemap.fit(points);
  }, [basemap, branchId, points]);
  return { box, basemap, moved };
}

/**
 * Live Dispatch's centre (vault: specs/Crumb Dispatch console layout, sections 5 to 10): branches,
 * where each open order goes, drivers on shift with their status, and the runs between them, north
 * up and to scale. A run the driver hasn't been given yet is dashed; a committed one is solid.
 * Selecting an order or a driver keeps what belongs to it bright and fades the rest.
 */
/** Points placed by the street map, in percent of its container like the plot's. */
function onBasemap(map: Basemap, el: HTMLElement, points: PlotPoint[]) {
  const w = el.clientWidth || 1;
  const h = el.clientHeight || 1;
  return new Map(
    points.map((p) => {
      const px = map.project(p);
      return [p.id, { x: (100 * px.x) / w, y: (100 * px.y) / h }];
    }),
  );
}

export function DispatchMap(props: {
  setup: MapSetup | null;
  points: MapPoints;
  tasks: DispatchTask[];
  drivers: DispatchDriver[];
  /** Newer GPS points from the live socket; only the map listens to them. */
  positions: Positions;
  branchId: string;
  branchName: (id: string) => string;
  selection: Selection;
  onSelect: (s: { kind: "order" | "driver"; id: string }) => void;
  /** The order being dragged, if any: drivers light up as places to drop it. */
  dragging: string | null;
  onDropOrder: (driverId: string, taskId: string) => void;
}) {
  const { setup, points, tasks, branchId, branchName, selection, onSelect, dragging, onDropOrder } = props;
  const gps = useSyncExternalStore(props.positions.subscribe, props.positions.get);
  const drivers = withPositions(props.drivers, gps);
  const placed = drivers.filter((d) => d.shift && d.location);
  const all: PlotPoint[] = [
    ...points.branches.map((b) => ({ id: `b:${b.id}`, ...b.point })),
    ...points.tasks.map((x) => ({ id: `t:${x.id}`, ...x.point })),
    ...placed.map((d) => ({ id: `d:${d.driver.id}`, lat: d.location!.lat, lng: d.location!.lng })),
  ];
  const { box, basemap } = useBasemap(setup, branchId, all);
  // On the street map, positions come from the map (and change as it moves); otherwise from the plot. Both in percent.
  const where = basemap && box.current ? onBasemap(basemap, box.current, all) : plot(all);
  const focus = mapFocus(selection, points, drivers, branchId);
  const dim = (set: keyof NonNullable<typeof focus>, id: string) => (focus && !focus[set].has(id) ? " dim" : "");
  const taskOf = new Map(tasks.map((x) => [x.task.id, x]));
  const unplaced = drivers.filter((d) => d.shift && !d.location).length;
  const shown = KEY.filter((a) => placed.some((d) => driverActivity(d) === a));
  const fleetState = mapDriverState(drivers);
  const homeless = !points.branches.some((b) => b.id === branchId);

  // Each run as a line: from the driver (when the run is theirs to drive and we know where they are), through the stops still ahead.
  const routes = points.runs.flatMap((r) => {
    const ahead = r.stops.filter((s) => !s.done).map((s) => where.get(`${s.kind === "pickup" ? "b" : "t"}:${s.id}`));
    const start = r.state !== "draft" ? where.get(`d:${r.driverId}`) : undefined;
    const line = [start, ...ahead].filter((p): p is { x: number; y: number } => !!p);
    return line.length > 1 ? [{ run: r, line }] : [];
  });

  return (
    <section className="ld-map" aria-label={t("Map")}>
      <div className={`ld-map-canvas${basemap ? " with-basemap" : ""}`}>
        <div ref={box} className="ld-basemap" />
        <span className="ld-map-north" aria-hidden="true">
          N
        </span>
        {basemap && <MapControls map={basemap} all={all} home={all.find((p) => p.id === `b:${branchId}`)} />}
        <svg className="ld-routes" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {routes.map(({ run, line }) => (
            <polyline
              key={run.id}
              className={`ld-route ${run.state === "draft" ? "planned" : "committed"}${focus?.runs.has(run.id) ? " focused" : ""}${dim("runs", run.id)}`}
              points={line.map((p) => `${p.x},${p.y}`).join(" ")}
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        {points.branches.map((b) => {
          const p = where.get(`b:${b.id}`)!;
          return (
            <span key={b.id} className={`ld-branch${b.id === branchId ? " home" : ""}${dim("branches", b.id)}`} style={{ left: `${p.x}%`, top: `${p.y}%` }} title={branchName(b.id)}>
              <span className="ld-branch-label">{branchName(b.id)}</span>
            </span>
          );
        })}
        {points.tasks.map((x) => {
          const p = where.get(`t:${x.id}`)!;
          const task = taskOf.get(x.id);
          const tone = task?.sla?.state === "late" || task?.sla?.state === "critical" ? " tone-danger" : task?.sla?.state === "warning" ? " tone-warn" : "";
          const label = task ? orderRef(task) : "";
          return (
            <button
              key={x.id}
              type="button"
              className={`ld-dropoff${tone}${selection?.kind === "order" && selection.id === x.id ? " selected" : ""}${dim("tasks", x.id)}`}
              style={{ left: `${p.x}%`, top: `${p.y}%` }}
              title={label}
              aria-label={t("Order {ref}", { ref: label })}
              onClick={() => onSelect({ kind: "order", id: x.id })}
            >
              <span className="ld-dropoff-label">{label}</span>
            </button>
          );
        })}
        {placed.map((d) => {
          const p = where.get(`d:${d.driver.id}`)!;
          const load = carrying(points, d.driver.id);
          const activity = driverActivity(d);
          const { label } = ACTIVITY[activity];
          // More than one order on board shows how many.
          const count = load > 1 && (activity === "delivering" || activity === "picking_up") ? load : null;
          return (
            <button
              key={d.driver.id}
              type="button"
              className={`ld-marker activity-${activity}${selection?.kind === "driver" && selection.id === d.driver.id ? " selected" : ""}${dragging ? " drop-target" : dim("drivers", d.driver.id)}`}
              // Positions are geography: they don't mirror in Arabic.
              style={{ left: `${p.x}%`, top: `${p.y}%` }}
              title={`${d.name} · ${t(label)}`}
              aria-label={`${d.name} · ${t(label)}`}
              onClick={() => onSelect({ kind: "driver", id: d.driver.id })}
              {...dropOn(d.driver.id, onDropOrder)}
            >
              <ActivityIcon activity={activity} />
              <span className="ld-marker-initials">{initials(d.name)}</span>
              {count && <span className="ld-marker-load">{count}</span>}
            </button>
          );
        })}
        {(fleetState || homeless) && (
          <p className="ld-map-empty small">
            {homeless && <span className="block">{t("Add this branch's location to see it on the map.")}</span>}
            {fleetState && <span className="block muted">{t(EMPTY_FLEET[fleetState])}</span>}
          </p>
        )}
      </div>
      {/* The key explains what's on the map: the drivers' states shown, and run lines once there are some. */}
      {(points.runs.length > 0 || shown.length > 0) && (
        <div className="ld-map-legend muted small">
          {shown.map((a) => (
            <span key={a} className="ld-legend-driver">
              <span className={`ld-legend-chip activity-${a}`}>
                <ActivityIcon activity={a} />
              </span>
              {t(ACTIVITY[a].label)}
            </span>
          ))}
          {points.runs.length > 0 && (
            <>
              <span className="ld-legend-run">
                <span className="ld-legend-line committed" aria-hidden="true" /> {t("Given to the driver")}
              </span>
              <span className="ld-legend-run">
                <span className="ld-legend-line planned" aria-hidden="true" /> {t("Planned, not sent yet")}
              </span>
            </>
          )}
          {unplaced > 0 && fleetState !== "waiting_for_location" && <span className="ld-map-note">{t("{n} on shift without a location yet", { n: unplaced })}</span>}
        </div>
      )}
    </section>
  );
}
