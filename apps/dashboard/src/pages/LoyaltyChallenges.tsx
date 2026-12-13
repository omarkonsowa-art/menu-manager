import { useState } from "react";
import { api, get, type Catalog } from "../api";
import { lang, nm, t } from "../i18n";
import { useOrg } from "../Shell";
import { Loading, money, Notice, useAction, useLoad } from "../ui";
import { challengeFrom, challengeToForm, emptyChallenge, emptyStep, STEP_KINDS, type ChallengeForm, type ChallengeProblem, type ChallengeRow, type StepKind, lp } from "./loyaltyModel";

const problem = (p: ChallengeProblem) =>
  ({
    name: t("Give the challenge a name in English and Arabic"),
    steps: t("A challenge has 1 to 5 steps"),
    goal: t("Type each step's goal: a whole number, 1 or more"),
    section: t("Pick the menu section for the step"),
    minLevel: t("The level needed is a whole number, 1 or more"),
    xp: t("The XP is a whole number, 0 or more"),
    dates: t("Type the dates as dates; the challenge has to end after it starts"),
  })[p];

const stepLabel = (k: StepKind) => ({ orders: t("Orders"), spend: t("Spending"), dishes: t("Different dishes"), branches: t("Different branches"), category: t("Items from a menu section") })[k];
const periodLabel = (p: ChallengeRow["period"]) => ({ once: t("Once, between its dates"), week: t("Every week (Saturday to Friday)"), month: t("Every month") })[p];
const statusLabel = (s: ChallengeRow["status"]) => ({ draft: t("Draft"), published: t("Published"), archived: t("Archived") })[s];

type Section = { id: string; label: string };

/**
 * Challenges (Crumb Loyalty): time-boxed goals with one or more steps. Only orders inside the
 * challenge's dates, its current week or month and its branches count. Finishing gives XP only.
 */
export function LoyaltyChallenges() {
  const { brands, branches } = useOrg();
  const { data, error, reload } = useLoad(() => get<{ challenges: ChallengeRow[] }>(lp("/loyalty/challenges")), []);
  const sections = useLoad(async () => {
    const lists = await Promise.all(brands.map((b) => get<Catalog>(`/brands/${b.id}/catalog`)));
    return lists.flatMap((c, i) => c.categories.map((s): Section => ({ id: s.id, label: brands.length > 1 ? `${nm(brands[i])} · ${lang() === "ar" ? s.name.ar || s.name.en : s.name.en || s.name.ar}` : lang() === "ar" ? s.name.ar || s.name.en : s.name.en || s.name.ar })));
  }, [brands.map((b) => b.id).join()]);
  const [editing, setEditing] = useState<{ id: string | null; form: ChallengeForm } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  const ar = lang() === "ar";
  const name = (r: { en: string; ar: string }) => (ar ? r.ar || r.en : r.en || r.ar);
  const sectionName = (id: string | null | undefined) => sections.data?.find((s) => s.id === id)?.label ?? "—";
  const stepText = (s: ChallengeRow["steps"][number]) => `${s.kind === "category" ? t("From {section}", { section: sectionName(s.categoryId) }) : stepLabel(s.kind)}: ${s.kind === "spend" ? money(s.target) : s.target.toLocaleString("en-US")}`;

  const save = async () => {
    if (!editing) return;
    const was = editing.id ? data.challenges.find((r) => r.id === editing.id) : undefined;
    const body = challengeFrom(editing.form, was?.sort ?? (data.challenges.at(-1)?.sort ?? 0) + 10);
    if (typeof body === "string") return action.setError(problem(body));
    if (await action.run(() => (editing.id ? api("PUT", lp(`/loyalty/challenges/${editing.id}`), body) : api("POST", lp("/loyalty/challenges"), body)))) {
      setSaved(editing.form.status === "published" ? t("Saved. Guests see it in the app now.") : t("Saved."));
      setEditing(null);
      await reload();
    }
  };

  return (
    <div className="stack">
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{action.error}</Notice>

      {editing ? (
        <ChallengeEditor
          form={editing.form}
          isNew={!editing.id}
          busy={action.busy}
          sections={sections.data ?? []}
          branches={branches.map((b) => ({ id: b.id, label: brands.length > 1 ? `${nm(brands.find((x) => x.id === b.brandId))} · ${nm(b)}` : nm(b) }))}
          onChange={(form) => setEditing({ ...editing, form })}
          onSave={() => void save()}
          onCancel={() => {
            action.setError(null);
            setEditing(null);
          }}
        />
      ) : (
        <div className="row-end" style={{ justifyContent: "flex-start" }}>
          <button type="button" className="primary" onClick={() => { setSaved(null); setEditing({ id: null, form: emptyChallenge() }); }}>
            {t("New challenge")}
          </button>
        </div>
      )}

      <section className="card stack">
        <h2>{t("Challenges")}</h2>
        <p className="muted small">{t("Goals for a set time, with one or more steps. Guests finish one when they reach every step and get its XP. Challenges give XP only, never tokens.")}</p>
        {!data.challenges.length ? (
          <p className="muted">{t("No challenges yet. Try one for a slow day of the week or a new menu section.")}</p>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Challenge")}</th>
                  <th>{t("Steps")}</th>
                  <th>{t("Repeats")}</th>
                  <th>{t("XP")}</th>
                  <th>{t("Status")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.challenges.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <strong>
                        <span aria-hidden="true">{c.icon}</span> {name(c.name)}
                      </strong>
                      {(c.description.en || c.description.ar) && <div className="muted small">{name(c.description)}</div>}
                      {c.minLevel > 1 && <div className="muted small">{t("From level {n}", { n: String(c.minLevel) })}</div>}
                    </td>
                    <td>
                      {c.steps.map((s, i) => (
                        <div key={i}>{stepText(s)}</div>
                      ))}
                      {c.branchIds.length > 0 && <div className="muted small">{tnBranches(c.branchIds.length)}</div>}
                    </td>
                    <td>{periodLabel(c.period)}</td>
                    <td dir="ltr">{c.xpReward.toLocaleString("en-US")}</td>
                    <td>{statusLabel(c.status)}</td>
                    <td className="actions">
                      <button type="button" className="link" onClick={() => { setSaved(null); setEditing({ id: c.id, form: challengeToForm(c) }); }}>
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

const tnBranches = (n: number) => (n === 1 ? t("At 1 branch") : t("At {n} branches", { n: String(n) }));

function ChallengeEditor({ form, isNew, busy, sections, branches, onChange, onSave, onCancel }: { form: ChallengeForm; isNew: boolean; busy: boolean; sections: Section[]; branches: { id: string; label: string }[]; onChange: (f: ChallengeForm) => void; onSave: () => void; onCancel: () => void }) {
  const set = (p: Partial<ChallengeForm>) => onChange({ ...form, ...p });
  const setStep = (i: number, p: Partial<ChallengeForm["steps"][number]>) => set({ steps: form.steps.map((s, j) => (j === i ? { ...s, ...p } : s)) });
  return (
    <section className="card stack" aria-label={isNew ? t("New challenge") : t("Edit challenge")}>
      <h2>{isNew ? t("New challenge") : t("Edit challenge")}</h2>
      <div className="grid-2">
        <label>
          {t("Name in English")}
          <input dir="ltr" value={form.nameEn} maxLength={60} onChange={(ev) => set({ nameEn: ev.target.value })} placeholder="Weekend trio" />
        </label>
        <label>
          {t("Name in Arabic")}
          <input dir="rtl" value={form.nameAr} maxLength={60} onChange={(ev) => set({ nameAr: ev.target.value })} placeholder="تلاتية الويك إند" />
        </label>
        <label>
          {t("Description in English")}
          <input dir="ltr" value={form.descriptionEn} maxLength={300} onChange={(ev) => set({ descriptionEn: ev.target.value })} />
        </label>
        <label>
          {t("Description in Arabic")}
          <input dir="rtl" value={form.descriptionAr} maxLength={300} onChange={(ev) => set({ descriptionAr: ev.target.value })} />
        </label>
      </div>

      <h3>{t("Steps")}</h3>
      <p className="muted small">{t("Guests need every step. Only orders inside the challenge's dates, its current week or month, and its branches count.")}</p>
      {form.steps.map((s, i) => (
        <div key={i} className="grid-2" role="group" aria-label={t("Step {n}", { n: String(i + 1) })}>
          <label>
            {t("Step {n} counts", { n: String(i + 1) })}
            <select value={s.kind} onChange={(ev) => setStep(i, { kind: ev.target.value as StepKind })}>
              {STEP_KINDS.map((k) => (
                <option key={k} value={k}>
                  {stepLabel(k)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {s.kind === "spend" ? t("Goal (EGP)") : t("Goal")}
            <input inputMode={s.kind === "spend" ? "decimal" : "numeric"} dir="ltr" value={s.goal} onChange={(ev) => setStep(i, { goal: ev.target.value })} />
          </label>
          {s.kind === "category" && (
            <label>
              {t("Menu section")}
              <select value={s.categoryId} onChange={(ev) => setStep(i, { categoryId: ev.target.value })}>
                <option value="">{t("Pick a section")}</option>
                {sections.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          {form.steps.length > 1 && (
            <div className="row-end" style={{ alignItems: "end" }}>
              <button type="button" className="link" onClick={() => set({ steps: form.steps.filter((_, j) => j !== i) })}>
                {t("Remove step")}
              </button>
            </div>
          )}
        </div>
      ))}
      {form.steps.length < 5 && (
        <div>
          <button type="button" onClick={() => set({ steps: [...form.steps, emptyStep()] })}>
            {t("Add a step")}
          </button>
        </div>
      )}

      <div className="grid-2">
        <label>
          {t("Repeats")}
          <select value={form.period} onChange={(ev) => set({ period: ev.target.value as ChallengeForm["period"] })}>
            <option value="once">{periodLabel("once")}</option>
            <option value="week">{periodLabel("week")}</option>
            <option value="month">{periodLabel("month")}</option>
          </select>
        </label>
        <label>
          {t("XP it gives")}
          <input inputMode="numeric" dir="ltr" value={form.xp} onChange={(ev) => set({ xp: ev.target.value })} />
        </label>
        <label>
          {t("Level needed")}
          <input inputMode="numeric" dir="ltr" value={form.minLevel} onChange={(ev) => set({ minLevel: ev.target.value })} />
        </label>
        <label>
          {t("Icon (an emoji)")}
          <input value={form.icon} maxLength={16} onChange={(ev) => set({ icon: ev.target.value })} />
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
          <select value={form.status} onChange={(ev) => set({ status: ev.target.value as ChallengeForm["status"] })}>
            <option value="draft">{statusLabel("draft")}</option>
            <option value="published">{statusLabel("published")}</option>
            <option value="archived">{statusLabel("archived")}</option>
          </select>
        </label>
      </div>

      <fieldset className="stack">
        <legend>{t("Branches")}</legend>
        <p className="muted small">{t("Leave all unticked for every branch.")}</p>
        {branches.map((b) => (
          <label key={b.id} className="check">
            <input type="checkbox" checked={form.branchIds.includes(b.id)} onChange={(ev) => set({ branchIds: ev.target.checked ? [...form.branchIds, b.id] : form.branchIds.filter((x) => x !== b.id) })} />
            {b.label}
          </label>
        ))}
      </fieldset>

      <div className="row-end">
        <button type="button" className="primary" disabled={busy} onClick={onSave}>
          {t("Save challenge")}
        </button>
        <button type="button" onClick={onCancel}>
          {t("Cancel")}
        </button>
      </div>
    </section>
  );
}
