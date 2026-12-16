import { useState } from "react";
import { stampRules, type LoyaltyConfig } from "@crumb/loyalty";
import { api, get } from "../api";
import { lang, t } from "../i18n";
import { Loading, Notice, useAction, useLoad } from "../ui";
import { emptyStamp, lp, STAMP_ARTS, stampFrom, stampToForm, type StampForm, type StampProblem, type StampRow } from "./loyaltyModel";

const problem = (p: StampProblem, pieces: number) =>
  ({
    name: t("Give the stamp a name in English and Arabic"),
    art: t("Pick the stamp's design"),
    order: t("List every piece once, from 1 to {n}, in the order they appear", { n: String(pieces) }),
  })[p];

const artLabel = (a: string) => ({ qaitbay: t("Qaitbay Citadel"), tram: t("The Raml tram"), bridge: t("Stanley Bridge"), library: t("Bibliotheca Alexandrina") })[a] ?? a;
const statusLabel = (s: StampRow["status"]) => ({ active: t("In the series"), archived: t("Archived") })[s];

/**
 * The stamp passport's series. Guests fill one mystery stamp at a time, piece by piece, from their
 * points; their 1st stamp is the 1st design here, and the series starts again after the last.
 * Archived designs stay in the stamp books that have them. How many points make a piece, and how
 * many pieces make a stamp, are on the Settings tab.
 */
export function LoyaltyStamps() {
  const list = useLoad(() => get<{ stamps: StampRow[] }>(lp("/loyalty/stamps")), []);
  const config = useLoad(() => get<{ current: { config: LoyaltyConfig } | null; defaults: LoyaltyConfig }>(lp("/loyalty/config")), []);
  const [editing, setEditing] = useState<{ id: string | null; form: StampForm } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  const error = list.error ?? config.error;
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!list.data || !config.data) return <Loading />;
  const rules = stampRules(config.data.current?.config ?? config.data.defaults);
  const stamps = list.data.stamps;
  const ar = lang() === "ar";
  const name = (r: { en: string; ar: string }) => (ar ? r.ar || r.en : r.en || r.ar);
  const active = stamps.filter((s) => s.status === "active");

  const save = async () => {
    if (!editing) return;
    const was = editing.id ? stamps.find((r) => r.id === editing.id) : undefined;
    const body = stampFrom(editing.form, rules.piecesPerStamp, was?.sort ?? (stamps.at(-1)?.sort ?? 0) + 10);
    if (typeof body === "string") return action.setError(problem(body, rules.piecesPerStamp));
    if (await action.run(() => (editing.id ? api("PUT", lp(`/loyalty/stamps/${editing.id}`), body) : api("POST", lp("/loyalty/stamps"), body)))) {
      setSaved(t("Saved."));
      setEditing(null);
      await list.reload();
    }
  };
  const starter = async () => {
    setSaved(null);
    const r = await action.run(() => api<{ added: number }>("POST", lp("/loyalty/stamps/starter")));
    if (r) {
      setSaved(r.added ? t("Added the Alexandria stamps.") : t("You already have all the Alexandria stamps."));
      await list.reload();
    }
  };
  const move = async (s: StampRow, by: -1 | 1) => {
    const i = stamps.findIndex((x) => x.id === s.id);
    const other = stamps[i + by];
    if (!other) return;
    setSaved(null);
    const body = (r: StampRow, sort: number) => ({ name: r.name, art: r.art, revealOrder: r.revealOrder, status: r.status, sort });
    if (await action.run(async () => {
      await api("PUT", lp(`/loyalty/stamps/${s.id}`), body(s, other.sort));
      await api("PUT", lp(`/loyalty/stamps/${other.id}`), body(other, s.sort === other.sort ? s.sort + by : s.sort));
    })) await list.reload();
  };

  return (
    <div className="stack">
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{action.error}</Notice>

      {editing ? (
        <StampEditor form={editing.form} isNew={!editing.id} pieces={rules.piecesPerStamp} busy={action.busy} onChange={(form) => setEditing({ ...editing, form })} onSave={() => void save()} onCancel={() => { action.setError(null); setEditing(null); }} />
      ) : (
        <div className="row-end" style={{ justifyContent: "flex-start" }}>
          <button type="button" className="primary" onClick={() => { setSaved(null); setEditing({ id: null, form: emptyStamp() }); }}>
            {t("New stamp")}
          </button>
          <button type="button" disabled={action.busy} onClick={() => void starter()}>
            {t("Add the Alexandria stamps")}
          </button>
        </div>
      )}

      <section className="card stack">
        <h2>{t("Stamp passport")}</h2>
        <p className="muted small">
          {t("Every {points} points tear off a piece of a mystery stamp; {pieces} pieces finish it and it goes into the guest's stamp book for good. Pieces never go back, even after a refund. Tokens are separate: spending them never takes a piece away.", { points: rules.piecePoints.toLocaleString("en-US"), pieces: String(rules.piecesPerStamp) })}
        </p>
        {!stamps.length ? (
          <p className="muted">{t("No stamps yet. Guests see a plain stamp until you add some.")}</p>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Order")}</th>
                  <th>{t("Stamp")}</th>
                  <th>{t("Design")}</th>
                  <th>{t("Pieces appear")}</th>
                  <th>{t("Status")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {stamps.map((s, i) => (
                  <tr key={s.id}>
                    <td dir="ltr">{s.status === "active" ? active.indexOf(s) + 1 : "–"}</td>
                    <td>
                      <strong>{name(s.name)}</strong>
                    </td>
                    <td>{artLabel(s.art)}</td>
                    <td dir="ltr">{s.revealOrder && s.revealOrder.length === rules.piecesPerStamp ? s.revealOrder.map((x) => x + 1).join(" ") : t("In order")}</td>
                    <td>{statusLabel(s.status)}</td>
                    <td className="actions">
                      <button type="button" className="link" disabled={action.busy || i === 0} onClick={() => void move(s, -1)} aria-label={t("Move up")}>
                        ↑
                      </button>
                      <button type="button" className="link" disabled={action.busy || i === stamps.length - 1} onClick={() => void move(s, 1)} aria-label={t("Move down")}>
                        ↓
                      </button>
                      <button type="button" className="link" onClick={() => { setSaved(null); setEditing({ id: s.id, form: stampToForm(s) }); }}>
                        {t("Edit")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="muted small">{t("Pieces are numbered left to right, top to bottom, two to a row.")}</p>
      </section>
    </div>
  );
}

function StampEditor({ form, isNew, pieces, busy, onChange, onSave, onCancel }: { form: StampForm; isNew: boolean; pieces: number; busy: boolean; onChange: (f: StampForm) => void; onSave: () => void; onCancel: () => void }) {
  const set = (p: Partial<StampForm>) => onChange({ ...form, ...p });
  const known = (STAMP_ARTS as readonly string[]).includes(form.art);
  return (
    <section className="card stack" aria-label={isNew ? t("New stamp") : t("Edit stamp")}>
      <h2>{isNew ? t("New stamp") : t("Edit stamp")}</h2>
      <div className="grid-2">
        <label>
          {t("Name in English")}
          <input dir="ltr" value={form.nameEn} maxLength={60} onChange={(ev) => set({ nameEn: ev.target.value })} placeholder="Qaitbay Citadel" />
        </label>
        <label>
          {t("Name in Arabic")}
          <input dir="rtl" value={form.nameAr} maxLength={60} onChange={(ev) => set({ nameAr: ev.target.value })} placeholder="قلعة قايتباي" />
        </label>
        <label>
          {t("Design")}
          <select value={known ? form.art : ""} onChange={(ev) => set({ art: ev.target.value || form.art })}>
            {STAMP_ARTS.map((a) => (
              <option key={a} value={a}>
                {artLabel(a)}
              </option>
            ))}
            {!known && <option value="">{form.art}</option>}
          </select>
        </label>
        <label>
          {t("Pieces appear in this order")}
          <input dir="ltr" value={form.order} onChange={(ev) => set({ order: ev.target.value })} placeholder={Array.from({ length: pieces }, (_, i) => i + 1).join(", ")} />
          <small className="muted">{t("Sea and details first, the landmark last. Empty means 1, 2, 3…")}</small>
        </label>
        <label>
          {t("Status")}
          <select value={form.status} onChange={(ev) => set({ status: ev.target.value as StampForm["status"] })}>
            <option value="active">{statusLabel("active")}</option>
            <option value="archived">{statusLabel("archived")}</option>
          </select>
        </label>
      </div>
      <div className="row-end">
        <button type="button" className="primary" disabled={busy} onClick={onSave}>
          {t("Save stamp")}
        </button>
        <button type="button" onClick={onCancel}>
          {t("Cancel")}
        </button>
      </div>
    </section>
  );
}
