import { useState } from "react";
import { api, get } from "../api";
import { lang, t } from "../i18n";
import { Loading, money, Notice, useAction, useLoad } from "../ui";
import { BADGE_KINDS, badgeFrom, badgeToForm, emptyBadge, type BadgeForm, type BadgeKind, type BadgeProblem, type BadgeRow, lp } from "./loyaltyModel";

const problem = (p: BadgeProblem) =>
  ({
    name: t("Give the badge a name in English and Arabic"),
    goal: t("Type the goal: a whole number, 1 or more"),
    xp: t("The XP is a whole number, 0 or more"),
    dates: t("Type the dates as dates; the badge has to end after it starts"),
  })[p];

const kindLabel = (k: BadgeKind) =>
  ({
    orders: t("Orders placed"),
    spend: t("Total spending"),
    streak: t("Days in a row"),
    level: t("Level reached"),
    redemptions: t("Rewards used"),
    branches: t("Different branches"),
    dishes: t("Different dishes"),
  })[k];
const statusLabel = (s: BadgeRow["status"]) => ({ draft: t("Draft"), published: t("Published"), archived: t("Archived") })[s];
const goalText = (b: BadgeRow) => (b.rule.kind === "spend" ? money(b.rule.target) : b.rule.target.toLocaleString("en-US"));

/**
 * Badges (Crumb Loyalty achievements). Guests unlock one when they reach its goal and get its XP:
 * XP only, never tokens, so badges add nothing to what rewards cost. "Add suggested badges" adds a
 * starter set as drafts; nothing unlocks until a badge is published.
 */
export function LoyaltyBadges() {
  const { data, error, reload } = useLoad(() => get<{ achievements: BadgeRow[] }>(lp("/loyalty/achievements")), []);
  const [editing, setEditing] = useState<{ id: string | null; form: BadgeForm } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  const ar = lang() === "ar";
  const name = (r: { en: string; ar: string }) => (ar ? r.ar || r.en : r.en || r.ar);

  const save = async () => {
    if (!editing) return;
    const was = editing.id ? data.achievements.find((r) => r.id === editing.id) : undefined;
    const body = badgeFrom(editing.form, was?.sort ?? (data.achievements.at(-1)?.sort ?? 0) + 10);
    if (typeof body === "string") return action.setError(problem(body));
    if (await action.run(() => (editing.id ? api("PUT", lp(`/loyalty/achievements/${editing.id}`), body) : api("POST", lp("/loyalty/achievements"), body)))) {
      setSaved(editing.form.status === "published" ? t("Saved. Guests can unlock it now.") : t("Saved."));
      setEditing(null);
      await reload();
    }
  };
  const suggested = async () => {
    setSaved(null);
    const r = await action.run(() => api<{ added: number }>("POST", lp("/loyalty/achievements/starter")));
    if (r) {
      const added = r.added;
      setSaved(added ? t("Added {n} suggested badges as drafts. Check them, then publish the ones you want.", { n: String(added) }) : t("You already have all the suggested badges."));
      await reload();
    }
  };

  return (
    <div className="stack">
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{action.error}</Notice>

      {editing ? (
        <BadgeEditor form={editing.form} isNew={!editing.id} busy={action.busy} onChange={(form) => setEditing({ ...editing, form })} onSave={() => void save()} onCancel={() => { action.setError(null); setEditing(null); }} />
      ) : (
        <div className="row-end" style={{ justifyContent: "flex-start" }}>
          <button type="button" className="primary" onClick={() => { setSaved(null); setEditing({ id: null, form: emptyBadge() }); }}>
            {t("New badge")}
          </button>
          <button type="button" disabled={action.busy} onClick={() => void suggested()}>
            {t("Add suggested badges")}
          </button>
        </div>
      )}

      <section className="card stack">
        <h2>{t("Badges")}</h2>
        <p className="muted small">{t("Guests unlock a badge when they reach its goal and get its XP. Badges give XP only, never tokens, so they add nothing to what rewards cost you.")}</p>
        {!data.achievements.length ? (
          <p className="muted">{t("No badges yet. Add the suggested ones to start.")}</p>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Badge")}</th>
                  <th>{t("Goal")}</th>
                  <th>{t("XP")}</th>
                  <th>{t("Status")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.achievements.map((b) => (
                  <tr key={b.id}>
                    <td>
                      <strong>
                        <span aria-hidden="true">{b.icon}</span> {name(b.name)}
                      </strong>
                      {(b.description.en || b.description.ar) && <div className="muted small">{name(b.description)}</div>}
                      {b.secret && <div className="muted small">{t("Hidden until unlocked")}</div>}
                    </td>
                    <td>
                      {kindLabel(b.rule.kind)}: <span dir="ltr">{goalText(b)}</span>
                    </td>
                    <td dir="ltr">{b.xpReward.toLocaleString("en-US")}</td>
                    <td>{statusLabel(b.status)}</td>
                    <td className="actions">
                      <button type="button" className="link" onClick={() => { setSaved(null); setEditing({ id: b.id, form: badgeToForm(b) }); }}>
                        {t("Edit")}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function BadgeEditor({ form, isNew, busy, onChange, onSave, onCancel }: { form: BadgeForm; isNew: boolean; busy: boolean; onChange: (f: BadgeForm) => void; onSave: () => void; onCancel: () => void }) {
  const set = (p: Partial<BadgeForm>) => onChange({ ...form, ...p });
  return (
    <section className="card stack" aria-label={isNew ? t("New badge") : t("Edit badge")}>
      <h2>{isNew ? t("New badge") : t("Edit badge")}</h2>
      <div className="grid-2">
        <label>
          {t("What it counts")}
          <select value={form.kind} onChange={(ev) => set({ kind: ev.target.value as BadgeKind })}>
            {BADGE_KINDS.map((k) => (
              <option key={k} value={k}>
                {kindLabel(k)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {form.kind === "spend" ? t("Goal (EGP)") : t("Goal")}
          <input inputMode={form.kind === "spend" ? "decimal" : "numeric"} dir="ltr" value={form.goal} onChange={(ev) => set({ goal: ev.target.value })} />
        </label>
        <label>
          {t("Name in English")}
          <input dir="ltr" value={form.nameEn} maxLength={60} onChange={(ev) => set({ nameEn: ev.target.value })} placeholder="First week" />
        </label>
        <label>
          {t("Name in Arabic")}
          <input dir="rtl" value={form.nameAr} maxLength={60} onChange={(ev) => set({ nameAr: ev.target.value })} placeholder="أول أسبوع" />
        </label>
        <label>
          {t("Description in English")}
          <input dir="ltr" value={form.descriptionEn} maxLength={300} onChange={(ev) => set({ descriptionEn: ev.target.value })} />
        </label>
        <label>
          {t("Description in Arabic")}
          <input dir="rtl" value={form.descriptionAr} maxLength={300} onChange={(ev) => set({ descriptionAr: ev.target.value })} />
        </label>
        <label>
          {t("Icon (an emoji)")}
          <input value={form.icon} maxLength={16} onChange={(ev) => set({ icon: ev.target.value })} />
        </label>
        <label>
          {t("XP it gives")}
          <input inputMode="numeric" dir="ltr" value={form.xp} onChange={(ev) => set({ xp: ev.target.value })} />
        </label>
        <label>
          {t("Starts")}
          <input type="date" value={form.starts} onChange={(ev) => set({ starts: ev.target.value })} />
        </label>
        <label>
          {t("Ends")}
          <input type="date" value={form.ends} onChange={(ev) => set({ ends: ev.target.value })} />
        </label>
        <label>
          {t("Status")}
          <select value={form.status} onChange={(ev) => set({ status: ev.target.value as BadgeForm["status"] })}>
            <option value="draft">{statusLabel("draft")}</option>
            <option value="published">{statusLabel("published")}</option>
            <option value="archived">{statusLabel("archived")}</option>
          </select>
        </label>
      </div>
      <label className="check">
        <input type="checkbox" checked={form.secret} onChange={(ev) => set({ secret: ev.target.checked })} />
        {t("Hidden until unlocked (a surprise)")}
      </label>
      <p className="small muted">{t("Guests who already reached the goal unlock it on their next order.")}</p>
      <div className="row-end">
        <button type="button" className="primary" disabled={busy} onClick={onSave}>
          {t("Save badge")}
        </button>
        <button type="button" onClick={onCancel}>
          {t("Cancel")}
        </button>
      </div>
    </section>
  );
}
