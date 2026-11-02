import { useState } from "react";
import { Link, useParams } from "react-router";
import { api, get, type Branch } from "../api";
import { useConfirm } from "../Confirm";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { nm, t } from "../i18n";
import { Loading, money, Notice, useAction, useLoad } from "../ui";
import { clock, DRIVER_LABEL } from "./DispatchPanel";
import type { DispatchDriver } from "./dispatchModel";
import { cashTone, driverRows, localMidnight, type CodExposure, type DriverDay, type DriverRow } from "./dispatchDrivers";

/* ----- what the Dispatch API returns (apps/api/src/dispatch.ts fleetDrivers) ----- */

type Vehicle = "motorbike" | "car" | "bicycle" | "on_foot";

interface FleetDriver {
  driver: { id: string; homeBranchId: string; capacityUnits: number; vehicle: Vehicle; active: boolean };
  name: string;
  phone: string | null;
  /** Branches besides the home branch the driver may pick up from. */
  branchIds: string[];
  /** Whether the driver can sign in to the driver app. The PIN itself is never sent back. */
  login: { phone: string; pinSetAt: string } | null;
}

const VEHICLES: { key: Vehicle; label: string }[] = [
  { key: "motorbike", label: "Motorbike" },
  { key: "car", label: "Car" },
  { key: "bicycle", label: "Bicycle" },
  { key: "on_foot", label: "On foot" },
];
const vehicleLabel = (v: Vehicle) => t(VEHICLES.find((x) => x.key === v)?.label ?? v);

interface Draft {
  name: string;
  phone: string;
  homeBranchId: string;
  branchIds: string[];
  vehicle: Vehicle;
  capacityUnits: number;
  /** Empty: Crumb makes the PIN. */
  pin: string;
}

/** Six digits, the same rule the API checks (apps/api/src/dispatch-driver.ts chosenPin). */
const PIN_PATTERN = "\\d{6}";
const pinOk = (pin: string) => pin === "" || /^\d{6}$/.test(pin);
const digitsOnly = (v: string) => v.replace(/\D/g, "").slice(0, 6);

/** A new PIN, shown once: the driver signs in to the driver app with their phone number and it. */
interface Issued {
  name: string;
  phone: string;
  pin: string;
}

function BranchChecks({ branches, homeBranchId, value, onChange }: { branches: Branch[]; homeBranchId: string; value: string[]; onChange: (ids: string[]) => void }) {
  const others = branches.filter((b) => b.id !== homeBranchId);
  if (!others.length) return null;
  return (
    <fieldset className="stack">
      <legend>{t("Can also pick up from")}</legend>
      <div className="check-columns">
        {others.map((b) => (
          <label key={b.id} className="check">
            <input type="checkbox" checked={value.includes(b.id)} onChange={(e) => onChange(e.target.checked ? [...value, b.id] : value.filter((x) => x !== b.id))} />
            {nm(b)}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/**
 * The branch's drivers (section 13): who's on shift and doing what, their day so far (deliveries,
 * average time, SLA) and the cash they carry against their limit. With dispatch.drivers.manage it's
 * also where drivers are set up: add one (a new staff member with their driver app PIN), choose the
 * branches they work from, reset a PIN, take them off the fleet.
 */
export function DispatchDrivers() {
  const { branchId = "" } = useParams();
  const { branches } = useOrg();
  const { can } = useSession();
  const ask = useConfirm();
  const branch = branches.find((b) => b.id === branchId);
  const manage = can("dispatch.drivers.manage");
  const { data, error, reload } = useLoad(async () => {
    const [live, days, cod, fleet] = await Promise.all([
      get<DispatchDriver[]>(`/dispatch/branches/${branchId}/drivers`),
      // The day's numbers and the cash are extras: without them the table still shows who's working.
      get<DriverDay[]>(`/dispatch/branches/${branchId}/driver-stats?since=${encodeURIComponent(localMidnight().toISOString())}`).catch(() => []),
      get<CodExposure[]>(`/dispatch/branches/${branchId}/cod`).catch(() => []),
      manage ? get<FleetDriver[]>(`/dispatch/branches/${branchId}/fleet`) : Promise.resolve([]),
    ]);
    return { rows: driverRows(live, days, cod), fleet };
  }, [branchId, manage]);
  const blank = (): Draft => ({ name: "", phone: "", homeBranchId: branchId, branchIds: [], vehicle: "motorbike", capacityUnits: 4, pin: "" });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<{ id: string; branchIds: string[]; vehicle: Vehicle; capacityUnits: number } | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  /** The driver whose PIN is being changed, and the PIN typed for them (empty: Crumb makes one). */
  const [pinFor, setPinFor] = useState<{ driver: FleetDriver; pin: string } | null>(null);
  const action = useAction();

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;

  const branchName = (id: string) => nm(branches.find((b) => b.id === id)) || t("Another branch");
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => d && { ...d, [k]: v });
  const fleetOf = (id: string) => data.fleet.find((f) => f.driver.id === id);

  const create = async () => {
    if (!draft) return;
    const made = await action.run(() =>
      api<{ id: string; pin: string; phone: string }>("POST", "/dispatch/drivers", {
        staff: { name: draft.name.trim(), phone: draft.phone },
        homeBranchId: draft.homeBranchId,
        branchIds: draft.branchIds.filter((b) => b !== draft.homeBranchId),
        vehicle: draft.vehicle,
        capacityUnits: draft.capacityUnits,
        ...(draft.pin ? { pin: draft.pin } : {}),
      }),
    );
    if (!made) return;
    setIssued({ name: draft.name.trim(), phone: made.phone, pin: made.pin });
    setDraft(null);
    await reload();
  };

  const savePin = async () => {
    if (!pinFor) return;
    const d = pinFor.driver;
    const res = await action.run(() => api<{ pin: string; phone: string }>("POST", `/dispatch/drivers/${d.driver.id}/pin`, pinFor.pin ? { pin: pinFor.pin } : {}));
    if (!res) return;
    setPinFor(null);
    setIssued({ name: d.name, phone: res.phone, pin: res.pin });
    await reload();
  };

  const setActive = async (d: FleetDriver, active: boolean) => {
    if (!active) {
      const ok = await ask({ title: t("Take {name} off the fleet?", { name: d.name }), body: t("They're signed out of the driver app and can't start shifts. You can put them back later."), confirmLabel: t("Take off fleet"), danger: true });
      if (!ok) return;
    }
    await action.run(() => api("PATCH", `/dispatch/drivers/${d.driver.id}`, { active }));
    await reload();
  };

  const save = async () => {
    if (!editing) return;
    const done = await action.run(() => api("PATCH", `/dispatch/drivers/${editing.id}`, { branchIds: editing.branchIds, vehicle: editing.vehicle, capacityUnits: editing.capacityUnits }));
    if (done !== undefined) setEditing(null);
    await reload();
  };

  const columns = manage ? 7 : 6;
  const editRow = (f: FleetDriver, e: NonNullable<typeof editing>) => (
    <tr key={f.driver.id}>
      <td colSpan={columns}>
        <form
          className="stack"
          onSubmit={(ev) => {
            ev.preventDefault();
            void save();
          }}
        >
          <strong>{f.name}</strong>
          <div className="grid-2">
            <label>
              {t("Vehicle")}
              <select value={e.vehicle} onChange={(ev) => setEditing({ ...e, vehicle: ev.target.value as Vehicle })}>
                {VEHICLES.map((v) => (
                  <option key={v.key} value={v.key}>
                    {t(v.label)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("Orders per trip")}
              <input type="number" min={1} max={20} value={e.capacityUnits} onChange={(ev) => setEditing({ ...e, capacityUnits: Number(ev.target.value) })} />
            </label>
          </div>
          <BranchChecks branches={branches} homeBranchId={f.driver.homeBranchId} value={e.branchIds} onChange={(ids) => setEditing({ ...e, branchIds: ids })} />
          <div className="row-end inline">
            <button className="primary" disabled={action.busy}>
              {t("Save")}
            </button>
            <button type="button" className="ghost" onClick={() => setEditing(null)}>
              {t("Cancel")}
            </button>
          </div>
        </form>
      </td>
    </tr>
  );

  const row = ({ live: d, day, cod }: DriverRow) => {
    const f = fleetOf(d.driver.id);
    if (f && editing?.id === f.driver.id) return editRow(f, editing);
    const tone = cashTone(cod);
    return (
      <tr key={d.driver.id}>
        <td>
          <Link to={`/branches/${branchId}?driver=${encodeURIComponent(d.driver.id)}`}>
            <strong>{d.name}</strong>
          </Link>
          <span className="muted small block">
            {[d.phone, d.driver.vehicle && vehicleLabel(d.driver.vehicle as Vehicle), t("{n} per trip", { n: d.driver.capacityUnits })].filter(Boolean).join(" · ")}
          </span>
        </td>
        <td>
          <span className={`ld-status status-${d.status}`}>{t(d.returning && d.status === "available" ? "Returning" : DRIVER_LABEL[d.status])}</span>
        </td>
        <td>
          {d.shift ? (
            <>
              {t(d.shift.state === "on_break" ? "On break" : "On shift")}
              {d.shift.startedAt && <span className="muted small block num-inline">{t("Since {time}", { time: clock(d.shift.startedAt) })}</span>}
            </>
          ) : (
            <span className="muted">{t("Off shift")}</span>
          )}
        </td>
        <td>
          {branchName(d.driver.homeBranchId)}
          {f && f.branchIds.length > 0 && <span className="muted small block">{t("Also {branches}", { branches: f.branchIds.map(branchName).join(", ") })}</span>}
          {!f && d.driver.homeBranchId !== branchId && <span className="muted small block">{t("From another branch")}</span>}
        </td>
        <td className="num-inline">
          {day && day.delivered > 0 ? (
            <>
              {t("{n} delivered", { n: day.delivered })}
              <span className="muted small block">
                {[day.avgMinutes != null && t("Avg {n} min", { n: day.avgMinutes }), day.onTimePct != null && t("SLA {n}%", { n: day.onTimePct })].filter(Boolean).join(" · ")}
              </span>
            </>
          ) : (
            <span className="muted">{t("None yet")}</span>
          )}
        </td>
        <td className={`num-inline${tone ? ` tone-${tone}` : ""}`}>
          {cod ? (
            <>
              {money(cod.held)}
              <span className="muted small block">
                {cod.limit != null ? t("Limit {amount}", { amount: money(cod.limit) }) : t("No limit")}
                {cod.pending > 0 && ` · ${t("{amount} to collect", { amount: money(cod.pending) })}`}
              </span>
            </>
          ) : (
            <span className="muted">—</span>
          )}
        </td>
        {manage && (
          <td>
            {f && (
              <div className="row-end inline">
                {!f.login && <span className="pill warn">{t("No PIN yet")}</span>}
                <button className="ghost small-button" disabled={action.busy} onClick={() => {
                    setIssued(null);
                    setPinFor({ driver: f, pin: "" });
                  }}>
                  {f.login ? t("Reset PIN") : t("Set PIN")}
                </button>
                <button className="ghost small-button" disabled={action.busy} onClick={() => setEditing({ id: f.driver.id, branchIds: f.branchIds, vehicle: f.driver.vehicle, capacityUnits: f.driver.capacityUnits })}>
                  {t("Edit")}
                </button>
                <button className="ghost small-button" disabled={action.busy} onClick={() => void setActive(f, false)}>
                  {t("Take off fleet")}
                </button>
              </div>
            )}
          </td>
        )}
      </tr>
    );
  };

  const off = data.fleet.filter((d) => !d.driver.active);
  const onShift = data.rows.filter((r) => r.live.shift).length;

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{t("Drivers")}</h1>
          <p className="muted">
            {t("Drivers based at {branch} or approved to pick up there.", { branch: nm(branch) })} {data.rows.length > 0 && t("{n} of {total} on shift.", { n: onShift, total: data.rows.length })}
          </p>
        </div>
        {manage && !draft && (
          <div className="row-end inline">
            <button className="primary" onClick={() => setDraft(blank())}>
              {t("Add driver")}
            </button>
          </div>
        )}
      </div>
      {action.error && <Notice kind="error">{action.error}</Notice>}
      {issued && (
        <div className="notice notice-success stack" role="status">
          <span>{t("{name} signs in to the driver app with {phone} and PIN:", { name: issued.name, phone: issued.phone })}</span>
          <strong className="dispatch-pin">{issued.pin}</strong>
          <span className="muted small">{t("This PIN is shown only once. Give it to the driver now.")}</span>
          <p className="row-end">
            <button className="ghost small-button" onClick={() => setIssued(null)}>
              {t("Done")}
            </button>
          </p>
        </div>
      )}
      {pinFor && (
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            void savePin();
          }}
        >
          <h2>{pinFor.driver.login ? t("New PIN for {name}", { name: pinFor.driver.name }) : t("Set a PIN for {name}", { name: pinFor.driver.name })}</h2>
          <label>
            {t("PIN (optional)")}
            <input
              inputMode="numeric"
              autoComplete="off"
              pattern={PIN_PATTERN}
              value={pinFor.pin}
              onChange={(e) => setPinFor((x) => x && { ...x, pin: digitsOnly(e.target.value) })}
              placeholder={t("6 digits")}
              autoFocus
            />
          </label>
          <p className="muted small">
            {t("Type 6 digits to choose the PIN, or leave it empty and Crumb makes one.")}{" "}
            {pinFor.driver.login && t("Their old PIN stops working and the driver app signs them out. Tell them the new PIN in person or by phone.")}
          </p>
          <div className="row-end inline">
            <button className="primary" disabled={action.busy || !pinOk(pinFor.pin)}>
              {pinFor.pin ? t("Set this PIN") : t("Make a PIN")}
            </button>
            <button type="button" className="ghost" onClick={() => setPinFor(null)}>
              {t("Cancel")}
            </button>
          </div>
        </form>
      )}
      {draft && (
        <form
          className="card stack"
          onSubmit={(e) => {
            e.preventDefault();
            void create();
          }}
        >
          <h2>{t("Add driver")}</h2>
          <div className="grid-2">
            <label>
              {t("Name")}
              <input value={draft.name} onChange={(e) => set("name", e.target.value)} maxLength={120} required autoFocus />
            </label>
            <label>
              {t("Phone number")}
              <input type="tel" inputMode="tel" value={draft.phone} onChange={(e) => set("phone", e.target.value)} placeholder="01001234567" required />
            </label>
            <label>
              {t("Home branch")}
              <select value={draft.homeBranchId} onChange={(e) => set("homeBranchId", e.target.value)}>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {nm(b)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("Vehicle")}
              <select value={draft.vehicle} onChange={(e) => set("vehicle", e.target.value as Vehicle)}>
                {VEHICLES.map((v) => (
                  <option key={v.key} value={v.key}>
                    {t(v.label)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("Orders per trip")}
              <input type="number" min={1} max={20} value={draft.capacityUnits} onChange={(e) => set("capacityUnits", Number(e.target.value))} />
            </label>
          </div>
          <BranchChecks branches={branches} homeBranchId={draft.homeBranchId} value={draft.branchIds} onChange={(ids) => set("branchIds", ids)} />
          <label>
            {t("PIN (optional)")}
            <input inputMode="numeric" autoComplete="off" pattern={PIN_PATTERN} value={draft.pin} onChange={(e) => set("pin", digitsOnly(e.target.value))} placeholder={t("6 digits")} />
          </label>
          <p className="muted small">{t("Type 6 digits to choose the driver's PIN, or leave it empty and Crumb makes one. Their phone number can only be used by one driver.")}</p>
          <div className="row-end inline">
            <button className="primary" disabled={action.busy || !draft.name.trim() || !draft.phone.trim() || !pinOk(draft.pin)}>
              {t("Add driver")}
            </button>
            <button type="button" className="ghost" onClick={() => setDraft(null)}>
              {t("Cancel")}
            </button>
          </div>
        </form>
      )}
      {!data.rows.length && !draft && <Notice>{manage ? t("No drivers at this branch yet. Add the first one.") : t("No drivers at this branch yet. Someone who can manage drivers adds them here.")}</Notice>}
      {data.rows.length > 0 && (
        <div className="table-scroll">
          <table className="table card dispatch-drivers">
            <thead>
              <tr>
                <th>{t("Driver")}</th>
                <th>{t("Now")}</th>
                <th>{t("Shift")}</th>
                <th>{t("Branches")}</th>
                <th>{t("Today")}</th>
                <th>{t("Cash on delivery")}</th>
                {manage && <th />}
              </tr>
            </thead>
            <tbody>{data.rows.map(row)}</tbody>
          </table>
        </div>
      )}
      {off.length > 0 && (
        <>
          <h2>{t("Off the fleet")}</h2>
          <div className="table-scroll">
            <table className="table card">
              <thead>
                <tr>
                  <th>{t("Driver")}</th>
                  <th>{t("Branches")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {off.map((d) => (
                  <tr key={d.driver.id}>
                    <td>
                      <strong>{d.name}</strong>
                      <span className="muted small block">{d.login?.phone ?? d.phone ?? "—"}</span>
                    </td>
                    <td>{branchName(d.driver.homeBranchId)}</td>
                    <td>
                      <div className="row-end inline">
                        <button className="ghost small-button" disabled={action.busy} onClick={() => void setActive(d, true)}>
                          {t("Put back on fleet")}
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
