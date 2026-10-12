import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { api, get, type BranchMenu, type MenuRecord, type Schedule } from "../api";
import { useOrg } from "../Shell";
import { useSession } from "../session";
import { useConfirm } from "../Confirm";
import { ScheduleEditor, cleanSchedule, scheduleText } from "../schedule";
import { Bilingual, Loading, Notice, useAction, useLoad } from "../ui";
import { lname } from "../branchModel";
import { nm, t } from "../i18n";

const ZONES = ["Africa/Cairo", "Asia/Riyadh", "Asia/Dubai", "Asia/Kuwait", "Asia/Qatar", "Asia/Amman", "Europe/London"];

/**
 * Which of the brand's menus this branch runs, and when, in the branch's own time. Like every
 * other change, nothing reaches guests until the branch publishes.
 */
export function MenuHours() {
  const ask = useConfirm();
  const { branchId } = useParams();
  const { branches } = useOrg();
  const branch = branches.find((b) => b.id === branchId);
  const { can } = useSession();
  const running = useLoad(() => get<{ timezone: string; menus: BranchMenu[] }>(`/branches/${branchId}/menus`), [branchId]);
  const all = useLoad(() => (branch ? get<MenuRecord[]>(`/brands/${branch.brandId}/menus`) : Promise.resolve([])), [branch?.brandId]);
  const [editing, setEditing] = useState<{ menu: MenuRecord; current: BranchMenu | null } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const { busy, error, run } = useAction();

  if (running.error || all.error) return <Notice kind="error">{running.error ?? all.error}</Notice>;
  if (!running.data || !all.data) return <Loading what={t("menus")} />;
  const byId = new Map(running.data.menus.map((m) => [m.id, m]));
  const mayEdit = can("menu.schedule");
  const on = running.data.menus;
  const off = all.data.filter((m) => !byId.has(m.id));
  const record = (id: string) => all.data!.find((m) => m.id === id);

  const stop = async (m: BranchMenu) => {
    if (!(await ask({ title: t("Stop running \"{name}\" at {branch}?", { name: lname(m.name), branch: nm(branch) }), confirmLabel: t("Stop running"), danger: true }))) return;
    if (await run(() => api("DELETE", `/branches/${branchId}/menus/${m.id}`))) {
      setSaved(t("\"{name}\" comes off this branch at the next publish.", { name: lname(m.name) }));
      await running.reload();
    }
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Menus & Scheduling")}</h1>
          <p className="muted">
            {t("{branch}: choose which menus run here and when. While several are on, guests see all their sections, highest priority first. The fallback shows when nothing else is on.", { branch: nm(branch) })}
          </p>
        </div>
      </div>
      <Notice kind="success">
        {saved && (
          <>
            {saved} <Link to={`/branches/${branchId}/publish`}>{t("Preview & Publish")}</Link>
          </>
        )}
      </Notice>
      <Notice kind="error">{error}</Notice>
      <Timezone key={`${branchId}:${running.data.timezone}`} branchId={branchId!} timezone={running.data.timezone} onSaved={() => void running.reload()} />

      <section className="card">
        <h2>{t("Running at this branch")}</h2>
        {on.length === 0 ? (
          <p className="muted">{t("No menus. Guests see every section all day.")}</p>
        ) : (
          <>
            {!on.some((m) => m.fallback) && <Notice kind="warning">{t("Mark one menu as the fallback so guests always see something. Publishing is blocked until then.")}</Notice>}
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Menu")}</th>
                  <th>{t("When")}</th>
                  <th className="num">{t("Priority")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {on.map((m) => (
                  <tr key={m.id}>
                    <td>
                      <Bilingual en={m.name.en} ar={m.name.ar} />
                      {m.fallback && <span className="pill ok">{t("Fallback")}</span>}
                    </td>
                    <td>{scheduleText(m.schedule)}</td>
                    <td className="num">{m.priority}</td>
                    <td className="actions">
                      {mayEdit && (
                        <>
                          <button className="ghost" onClick={() => setEditing({ menu: record(m.id)!, current: m })} disabled={!record(m.id)}>
                            {t("Edit")}
                          </button>
                          <button className="ghost" disabled={busy} onClick={() => void stop(m)}>
                            {t("Stop")}
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>

      {off.length > 0 && (
        <section className="card">
          <h2>{t("Other brand menus")}</h2>
          <ul className="plain-list">
            {off.map((m) => (
              <li key={m.id}>
                <Bilingual en={m.nameEn} ar={m.nameAr} />
                {mayEdit && (
                  <button className="ghost" onClick={() => setEditing({ menu: m, current: null })}>
                    {t("Run here")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {all.data.length === 0 && (
        <p className="muted">
          {t("The brand has no menus yet.")} {can("menu.edit") && branch && <Link to={`/brands/${branch.brandId}/menus`}>{t("Create one")}</Link>}
        </p>
      )}

      {editing && (
        <RunMenu
          branchId={branchId!}
          timezone={running.data.timezone}
          menu={editing.menu}
          current={editing.current}
          firstOne={on.length === 0}
          onClose={() => setEditing(null)}
          onSaved={async (msg) => {
            setEditing(null);
            setSaved(msg);
            await running.reload();
          }}
        />
      )}
    </>
  );
}

function Timezone({ branchId, timezone, onSaved }: { branchId: string; timezone: string; onSaved: () => void }) {
  const { can } = useSession();
  const [tz, setTz] = useState(timezone);
  const { busy, error, run } = useAction();
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (await run(() => api("PATCH", `/branches/${branchId}`, { timezone: tz.trim() }))) onSaved();
  };
  return (
    <form className="card toolbar" onSubmit={save}>
      <label className="grow">
        {t("Branch time zone")}
        <input list="zones" value={tz} onChange={(e) => setTz(e.target.value)} disabled={!can("branch.manage")} />
        <datalist id="zones">
          {ZONES.map((z) => (
            <option key={z} value={z} />
          ))}
        </datalist>
      </label>
      {can("branch.manage") && tz !== timezone && (
        <button className="primary" disabled={busy}>
          {t("Save time zone")}
        </button>
      )}
      <small className="muted block">{t("All menu and offer times on this branch are in this time zone.")}</small>
      <Notice kind="error">{error}</Notice>
    </form>
  );
}

function RunMenu(props: { branchId: string; timezone: string; menu: MenuRecord; current: BranchMenu | null; firstOne: boolean; onClose: () => void; onSaved: (msg: string) => void }) {
  const { branchId, timezone, menu, current, firstOne, onClose, onSaved } = props;
  const [priority, setPriority] = useState(String(current?.priority ?? 0));
  const [fallback, setFallback] = useState(current?.fallback ?? firstOne);
  const [schedule, setSchedule] = useState<Schedule>(current?.schedule ?? {});
  const { busy, error, setError, run } = useAction();
  const name = nm(menu);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!/^-?\d+$/.test(priority.trim())) return setError(t("Priority must be a whole number, such as 0 or 10."));
    if (schedule.weekly?.some((w) => !w.days.length)) return setError(t("Pick at least one day for each set of hours."));
    const ok = await run(() => api("PUT", `/branches/${branchId}/menus/${menu.id}`, { priority: Number(priority), fallback, schedule: cleanSchedule(schedule) }));
    if (ok) onSaved(t("Saved \"{name}\" at this branch.", { name }));
  };

  return (
    <div className="dialog-backdrop" onClick={onClose}>
      <form className="dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit} aria-label={t("Run {name}", { name })}>
        <h2>{current ? t("{name} at this branch", { name }) : t("Run {name} here", { name })}</h2>
        <p className="muted small">{t("Times are in {zone}.", { zone: timezone })}</p>
        <ScheduleEditor value={schedule} onChange={setSchedule} />
        <div className="grid-2">
          <label>
            {t("Priority")}
            <input inputMode="numeric" value={priority} onChange={(e) => setPriority(e.target.value)} />
            <small className="muted">{t("Higher comes first when menus overlap.")}</small>
          </label>
          <label className="check">
            <input type="checkbox" checked={fallback} onChange={(e) => setFallback(e.target.checked)} />
            {t("Fallback: show this when no other menu is on")}
          </label>
        </div>
        <Notice kind="error">{error}</Notice>
        <div className="row-end">
          <button type="button" className="ghost" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {busy ? t("Saving…") : t("Save")}
          </button>
        </div>
      </form>
    </div>
  );
}
