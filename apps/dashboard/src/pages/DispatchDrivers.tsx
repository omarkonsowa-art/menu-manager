import { useState } from "react";
import { Link, useParams } from "react-router";
import { api, get, type Branch } from "../api";
import { useConfirm } from "../Confirm";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { locale, nm, t } from "../i18n";
import { Loading, Notice, useAction, useLoad } from "../ui";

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
}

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
 * Setting up the branch's drivers from the Dispatcher Console: add a driver (a new staff member with
 * their driver app PIN), choose the branches they work from, reset a PIN, take them off the fleet.
 * Needs dispatch.drivers.manage, which any role can be given in Team & Roles.
 */
export function DispatchDrivers() {
  const { branchId = "" } = useParams();
  const { branches } = useOrg();
  const { can } = useSession();
  const ask = useConfirm();
  const branch = branches.find((b) => b.id === branchId);
  const allowed = can("dispatch.drivers.manage");
  const { data, error, reload } = useLoad(async () => (allowed ? get<FleetDriver[]>(`/dispatch/branches/${branchId}/fleet`) : []), [branchId, allowed]);
  const blank = (): Draft => ({ name: "", phone: "", homeBranchId: branchId, branchIds: [], vehicle: "motorbike", capacityUnits: 4 });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editing, setEditing] = useState<{ id: string; branchIds: string[]; vehicle: Vehicle; capacityUnits: number } | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const action = useAction();

  const back = (
    <Link className="button ghost" to=".." relative="path">
      {t("Back to dispatch")}
    </Link>
  );
  if (!allowed)
    return (
      <div className="stack">
        <Notice>{t("Adding and changing drivers needs the permission to manage drivers. Ask an owner to add it to your role in Team & Roles.")}</Notice>
        <p>{back}</p>
      </div>
    );
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;

  const branchName = (id: string) => nm(branches.find((b) => b.id === id)) || t("Another branch");
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => d && { ...d, [k]: v });

  const create = async () => {
    if (!draft) return;
    const made = await action.run(() =>
      api<{ id: string; pin: string; phone: string }>("POST", "/dispatch/drivers", {
        staff: { name: draft.name.trim(), phone: draft.phone },
        homeBranchId: draft.homeBranchId,
        branchIds: draft.branchIds.filter((b) => b !== draft.homeBranchId),
        vehicle: draft.vehicle,
        capacityUnits: draft.capacityUnits,
      }),
    );
    if (!made) return;
    setIssued({ name: draft.name.trim(), phone: made.phone, pin: made.pin });
    setDraft(null);
    await reload();
  };

  const resetPin = async (d: FleetDriver) => {
    const ok = await ask({
      title: t("Give {name} a new PIN?", { name: d.name }),
      body: t("Their old PIN stops working and the driver app signs them out. Tell them the new PIN in person or by phone."),
      confirmLabel: t("New PIN"),
    });
    if (!ok) return;
    const res = await action.run(() => api<{ pin: string; phone: string }>("POST", `/dispatch/drivers/${d.driver.id}/pin`, {}));
    if (res) setIssued({ name: d.name, phone: res.phone, pin: res.pin });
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

  const on = data.filter((d) => d.driver.active);
  const off = data.filter((d) => !d.driver.active);

  const row = (d: FleetDriver) =>
    editing?.id === d.driver.id ? (
      <tr key={d.driver.id}>
        <td colSpan={5}>
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <strong>{d.name}</strong>
            <div className="grid-2">
              <label>
                {t("Vehicle")}
                <select value={editing.vehicle} onChange={(e) => setEditing({ ...editing, vehicle: e.target.value as Vehicle })}>
                  {VEHICLES.map((v) => (
                    <option key={v.key} value={v.key}>
                      {t(v.label)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("Orders per trip")}
                <input type="number" min={1} max={20} value={editing.capacityUnits} onChange={(e) => setEditing({ ...editing, capacityUnits: Number(e.target.value) })} />
              </label>
            </div>
            <BranchChecks branches={branches} homeBranchId={d.driver.homeBranchId} value={editing.branchIds} onChange={(ids) => setEditing({ ...editing, branchIds: ids })} />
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
    ) : (
      <tr key={d.driver.id}>
        <td>
          <strong>{d.name}</strong>
          <span className="muted small block">{d.login?.phone ?? d.phone ?? "—"}</span>
        </td>
        <td>
          {branchName(d.driver.homeBranchId)}
          {d.branchIds.length > 0 && <span className="muted small block">{t("Also {branches}", { branches: d.branchIds.map(branchName).join(", ") })}</span>}
        </td>
        <td>
          {vehicleLabel(d.driver.vehicle)}
          <span className="muted small block">{t("{n} per trip", { n: d.driver.capacityUnits })}</span>
        </td>
        <td>
          {d.login ? (
            <span className="small">{t("PIN set {date}", { date: new Date(d.login.pinSetAt).toLocaleDateString(locale()) })}</span>
          ) : (
            <span className="pill warn">{t("No PIN yet")}</span>
          )}
        </td>
        <td>
          <div className="row-end inline">
            {d.driver.active ? (
              <>
                <button className="ghost small-button" disabled={action.busy} onClick={() => void resetPin(d)}>
                  {d.login ? t("Reset PIN") : t("Set PIN")}
                </button>
                <button className="ghost small-button" disabled={action.busy} onClick={() => setEditing({ id: d.driver.id, branchIds: d.branchIds, vehicle: d.driver.vehicle, capacityUnits: d.driver.capacityUnits })}>
                  {t("Edit")}
                </button>
                <button className="ghost small-button" disabled={action.busy} onClick={() => void setActive(d, false)}>
                  {t("Take off fleet")}
                </button>
              </>
            ) : (
              <button className="ghost small-button" disabled={action.busy} onClick={() => void setActive(d, true)}>
                {t("Put back on fleet")}
              </button>
            )}
          </div>
        </td>
      </tr>
    );

  const table = (rows: FleetDriver[]) => (
    <div className="table-scroll">
      <table className="table card">
        <thead>
          <tr>
            <th>{t("Driver")}</th>
            <th>{t("Branches")}</th>
            <th>{t("Vehicle")}</th>
            <th>{t("Driver app")}</th>
            <th />
          </tr>
        </thead>
        <tbody>{rows.map(row)}</tbody>
      </table>
    </div>
  );

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{t("Drivers")}</h1>
          <p className="muted">{t("Drivers based at {branch} or approved to pick up there. They sign in to the driver app with their phone number and PIN.", { branch: nm(branch) })}</p>
        </div>
        <div className="row-end inline">
          {back}
          {!draft && (
            <button className="primary" onClick={() => setDraft(blank())}>
              {t("Add driver")}
            </button>
          )}
        </div>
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
          <p className="muted small">{t("Crumb makes a PIN for the driver when you add them. Their phone number can only be used by one driver.")}</p>
          <div className="row-end inline">
            <button className="primary" disabled={action.busy || !draft.name.trim() || !draft.phone.trim()}>
              {t("Add driver")}
            </button>
            <button type="button" className="ghost" onClick={() => setDraft(null)}>
              {t("Cancel")}
            </button>
          </div>
        </form>
      )}
      {!data.length && !draft && <Notice>{t("No drivers at this branch yet. Add the first one.")}</Notice>}
      {on.length > 0 && table(on)}
      {off.length > 0 && (
        <>
          <h2>{t("Off the fleet")}</h2>
          {table(off)}
        </>
      )}
    </div>
  );
}
