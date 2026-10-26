import { t } from "../i18n";
import { initials, plot, type DispatchDriver, type DriverStatus } from "./dispatchModel";

/** A small sign next to a driver's initials, so the fleet reads at a glance; available drivers need none. */
const GLYPH: Partial<Record<DriverStatus, string>> = { reserved: "•", at_pickup: "↓", on_run: "→", on_break: "⏸", gps_stale: "!" };

const STATUS_LABEL: Record<DriverStatus, string> = {
  available: "Available",
  reserved: "Reserved",
  at_pickup: "At pickup",
  on_run: "On a run",
  on_break: "On break",
  unavailable: "Off shift",
  gps_stale: "No recent location",
};

/**
 * Live Dispatch's centre: where every driver on shift is, from their last shared location, north up
 * and to scale. Selecting a driver dims the others. Branches, customers and routes join it with the
 * maps provider.
 */
export function DispatchMap(props: { drivers: DispatchDriver[]; selectedDriver: string | null; onSelect: (driverId: string) => void }) {
  const { drivers, selectedDriver, onSelect } = props;
  const placed = drivers.filter((d) => d.shift && d.location);
  const where = plot(placed.map((d) => ({ id: d.driver.id, lat: d.location!.lat, lng: d.location!.lng })));
  const unplaced = drivers.filter((d) => d.shift && !d.location).length;

  return (
    <section className="ld-map" aria-label={t("Map")}>
      <div className="ld-map-canvas">
        <span className="ld-map-north" aria-hidden="true">
          N
        </span>
        {placed.map((d) => {
          const p = where.get(d.driver.id)!;
          const dim = selectedDriver !== null && selectedDriver !== d.driver.id;
          return (
            <button
              key={d.driver.id}
              type="button"
              className={`ld-marker status-${d.status}${selectedDriver === d.driver.id ? " selected" : ""}${dim ? " dim" : ""}`}
              // Positions are geography: they don't mirror in Arabic.
              style={{ left: `${p.x}%`, top: `${p.y}%` }}
              title={`${d.name} · ${t(STATUS_LABEL[d.status])}`}
              aria-label={`${d.name} · ${t(STATUS_LABEL[d.status])}`}
              onClick={() => onSelect(d.driver.id)}
            >
              <span className="ld-marker-initials">{initials(d.name)}</span>
              {GLYPH[d.status] && <span className="ld-marker-glyph">{GLYPH[d.status]}</span>}
            </button>
          );
        })}
        {!placed.length && <p className="ld-map-empty muted small">{t("Drivers show here once they share their location on shift.")}</p>}
      </div>
      {unplaced > 0 && <p className="ld-map-note muted small">{t("{n} on shift without a location yet", { n: unplaced })}</p>}
    </section>
  );
}
