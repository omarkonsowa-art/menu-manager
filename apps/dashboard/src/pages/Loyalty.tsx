import { useEffect, useState } from "react";
import { api, get } from "../api";
import { t } from "../i18n";
import { Loading, money, Notice, useAction, useLoad } from "../ui";
import { rulesFrom, toForm, type Form, type FormProblem, type ProgramRules } from "./loyaltyModel";

const problem = (p: FormProblem) =>
  ({
    rate: t("Type the points per pound, like 7.493"),
    step: t("The streak step is a whole percent from 0 to 100"),
    cap: t("The streak cap is from x1 to x5"),
    points: t("Points are whole numbers above 0"),
    value: t("Type how much money the points take off"),
    expiry: t("Points expire after 1 to 120 months, or leave it empty for never"),
  })[p];

/**
 * Guest points (Crumb Loyalty): how fast guests earn, the day streak, what points are worth and when
 * they expire. Orders earn once they're delivered, by the guest's phone number, wherever they were taken.
 */
export function Loyalty() {
  const { data, error, reload } = useLoad(() => get<ProgramRules>("/loyalty/program"), []);
  const [form, setForm] = useState<Form | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  useEffect(() => {
    if (data) setForm(toForm(data));
  }, [data]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!form) return <Loading />;
  const set = (p: Partial<Form>) => {
    setSaved(null);
    setForm({ ...form, ...p });
  };
  const rules = rulesFrom(form);
  const example = typeof rules === "string" ? null : rules;

  const save = async () => {
    if (typeof rules === "string") return action.setError(problem(rules));
    if (await action.run(() => api<ProgramRules>("PUT", "/loyalty/program", rules))) {
      setSaved(rules.enabled ? t("Saved. Delivered orders earn points now.") : t("Saved. Points are off: orders don't earn any."));
      await reload();
    }
  };

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{t("Guest points")}</h1>
          <p className="muted">{t("Guests earn points on every delivered order, matched by phone number, including phone and WhatsApp orders.")}</p>
        </div>
      </div>
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{action.error}</Notice>

      <section className="card stack">
        <label className="inline">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <strong>{t("Points are on")}</strong>
        </label>
        <div className="grid-2">
          <label>
            {t("Points per pound spent")}
            <input inputMode="decimal" dir="ltr" value={form.rate} onChange={(e) => set({ rate: e.target.value })} />
            <small className="muted">{t("On the food after discounts, not the delivery fee. Rounded down to whole points.")}</small>
          </label>
          <label>
            {t("Points expire after (months)")}
            <input inputMode="numeric" dir="ltr" value={form.expiry} onChange={(e) => set({ expiry: e.target.value })} placeholder={t("Never")} />
          </label>
        </div>
      </section>

      <section className="card stack">
        <h2>{t("Day streak")}</h2>
        <p className="muted small">{t("Ordering on days in a row multiplies the points. A missed day starts again at x1.")}</p>
        <div className="grid-2">
          <label>
            {t("Extra per day in a row (%)")}
            <input inputMode="numeric" dir="ltr" value={form.step} onChange={(e) => set({ step: e.target.value })} />
          </label>
          <label>
            {t("Highest multiplier (x)")}
            <input inputMode="decimal" dir="ltr" value={form.cap} onChange={(e) => set({ cap: e.target.value })} />
          </label>
        </div>
      </section>

      <section className="card stack">
        <h2>{t("What points are worth")}</h2>
        <div className="grid-2">
          <label>
            {t("Points")}
            <input inputMode="numeric" dir="ltr" value={form.redeemPoints} onChange={(e) => set({ redeemPoints: e.target.value })} />
          </label>
          <label>
            {t("Take off (EGP)")}
            <input inputMode="decimal" dir="ltr" value={form.redeemValue} onChange={(e) => set({ redeemValue: e.target.value })} />
          </label>
          <label>
            {t("Fewest points to spend")}
            <input inputMode="numeric" dir="ltr" value={form.minRedeem} onChange={(e) => set({ minRedeem: e.target.value })} />
          </label>
        </div>
        <p className="muted small">{t("Spending points at checkout comes in the next update.")}</p>
      </section>

      {example && (
        <p className="muted">
          {t("Example: 200 EGP of food earns {points} points on a first day and {streak} at the top of a streak, worth {worth}.", {
            points: Math.floor((20000 * example.earnRateMilli) / 100_000).toLocaleString("en-US"),
            streak: Math.floor((20000 * example.earnRateMilli * example.streakMaxPct) / 10_000_000).toLocaleString("en-US"),
            worth: money(Math.floor((Math.floor((20000 * example.earnRateMilli) / 100_000) * example.redeemValue) / example.redeemPoints)),
          })}
        </p>
      )}
      <div>
        <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
          {t("Save")}
        </button>
      </div>
    </div>
  );
}
