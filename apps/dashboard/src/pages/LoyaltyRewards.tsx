import { useState } from "react";
import type { LoyaltyConfig } from "@crumb/loyalty";
import { api, get } from "../api";
import { lang, t } from "../i18n";
import { Loading, money, Notice, useAction, useLoad } from "../ui";
import { emptyReward, rewardEconomics, rewardFrom, rewardToForm, type RewardForm, type RewardProblem, type RewardRow, lp } from "./loyaltyModel";

const problem = (p: RewardProblem) =>
  ({
    name: t("Give the reward a name in English and Arabic"),
    tokens: t("The price is a whole number of tokens, 1 or more"),
    value: t("Type what the reward is worth in pounds"),
    cost: t("Type what giving it costs you in pounds, or leave it empty"),
    minOrder: t("Type the smallest order in pounds, or leave it empty"),
    minLevel: t("The level needed is a whole number, 1 or more"),
    perGuestLimit: t("The limit per guest is a whole number, 1 or more, or empty for none"),
    stock: t("How many are left is a whole number, or empty for no limit"),
    dates: t("Type the dates as dates; the reward has to end after it starts"),
  })[p];

const kindLabel = (k: RewardRow["kind"]) => ({ discount: t("Discount on an online order"), product: t("A dish, handed over at the restaurant"), other: t("Something else, at the restaurant") })[k];
const statusLabel = (s: RewardRow["status"]) => ({ draft: t("Draft"), published: t("Published"), archived: t("Archived") })[s];

/**
 * What tokens buy (Crumb Loyalty marketplace). Owners add rewards as drafts, check what each costs
 * against the spending that earned it, and publish. Guests see published rewards in the app;
 * archived ones stay in history for redemptions already made.
 */
export function LoyaltyRewards() {
  const { data, error, reload } = useLoad(() => get<{ rewards: RewardRow[] }>(lp("/loyalty/rewards")), []);
  const settings = useLoad(() => get<{ current: { enabled: boolean; config: LoyaltyConfig } | null }>(lp("/loyalty/config")), []);
  const config = settings.data?.current?.enabled ? settings.data.current.config : null;
  const [editing, setEditing] = useState<{ id: string | null; form: RewardForm } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  const ar = lang() === "ar";
  const name = (r: { en: string; ar: string }) => (ar ? r.ar || r.en : r.en || r.ar);

  const save = async () => {
    if (!editing) return;
    const was = editing.id ? data.rewards.find((r) => r.id === editing.id) : undefined;
    const body = rewardFrom(editing.form, was?.sort ?? 0);
    if (typeof body === "string") return action.setError(problem(body));
    const sent = { ...body, productId: was?.productId ?? null };
    if (await action.run(() => (editing.id ? api("PUT", lp(`/loyalty/rewards/${editing.id}`), sent) : api("POST", lp("/loyalty/rewards"), sent)))) {
      setSaved(editing.form.status === "published" ? t("Saved. Guests see it in the app now.") : t("Saved."));
      setEditing(null);
      await reload();
    }
  };

  return (
    <div className="stack">
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{action.error}</Notice>
      {!config?.rewardRateBp && <Notice kind="info">{t("Switch the program on in Settings so guests earn tokens to spend here.")}</Notice>}

      {editing ? (
        <RewardEditor form={editing.form} isNew={!editing.id} config={config} busy={action.busy} onChange={(form) => setEditing({ ...editing, form })} onSave={() => void save()} onCancel={() => { action.setError(null); setEditing(null); }} />
      ) : (
        <div className="row-end" style={{ justifyContent: "flex-start" }}>
          <button type="button" className="primary" onClick={() => { setSaved(null); setEditing({ id: null, form: emptyReward() }); }}>
            {t("New reward")}
          </button>
        </div>
      )}

      <section className="card stack">
        <h2>{t("Rewards")}</h2>
        {!data.rewards.length ? (
          <p className="muted">{t("No rewards yet. Add one, check what it costs, then publish it.")}</p>
        ) : (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Reward")}</th>
                  <th>{t("Tokens")}</th>
                  <th>{t("Worth")}</th>
                  <th>{t("Costs you")}</th>
                  <th>{t("Earned on")}</th>
                  <th>{t("Left")}</th>
                  <th>{t("Status")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.rewards.map((r) => {
                  const e = config ? rewardEconomics(r.tokens, r.costMinor, config) : null;
                  return (
                    <tr key={r.id}>
                      <td>
                        <strong>{name(r.name)}</strong>
                        <div className="muted small">{kindLabel(r.kind)}</div>
                      </td>
                      <td dir="ltr">{r.tokens.toLocaleString("en-US")}</td>
                      <td>{money(r.valueMinor)}</td>
                      <td>{money(r.costMinor)}</td>
                      <td>{e ? `${money(e.spendMinor)} (${e.costPct}%)` : "—"}</td>
                      <td dir="ltr">{r.stock === null ? "∞" : r.stock.toLocaleString("en-US")}</td>
                      <td>{statusLabel(r.status)}</td>
                      <td className="actions">
                        <button type="button" className="link" onClick={() => { setSaved(null); setEditing({ id: r.id, form: rewardToForm(r) }); }}>
                          {t("Edit")}
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <small className="muted">{t("Earned on: the spending that earns the tokens at today's settings, and what the reward costs you as a share of it.")}</small>
      </section>
    </div>
  );
}

function RewardEditor({ form, isNew, config, busy, onChange, onSave, onCancel }: { form: RewardForm; isNew: boolean; config: LoyaltyConfig | null; busy: boolean; onChange: (f: RewardForm) => void; onSave: () => void; onCancel: () => void }) {
  const set = (p: Partial<RewardForm>) => onChange({ ...form, ...p });
  const tokens = Number(form.tokens);
  const cost = Math.round(Number((form.cost || "0").replace(",", ".")) * 100);
  const e = config && Number.isInteger(tokens) && tokens > 0 && Number.isFinite(cost) ? rewardEconomics(tokens, cost, config) : null;
  return (
    <section className="card stack" aria-label={isNew ? t("New reward") : t("Edit reward")}>
      <h2>{isNew ? t("New reward") : t("Edit reward")}</h2>
      <label>
        {t("What it is")}
        <select value={form.kind} onChange={(ev) => set({ kind: ev.target.value as RewardForm["kind"] })}>
          <option value="discount">{kindLabel("discount")}</option>
          <option value="product">{kindLabel("product")}</option>
          <option value="other">{kindLabel("other")}</option>
        </select>
      </label>
      <div className="grid-2">
        <label>
          {t("Name in English")}
          <input dir="ltr" value={form.nameEn} maxLength={80} onChange={(ev) => set({ nameEn: ev.target.value })} placeholder="EGP 50 off" />
        </label>
        <label>
          {t("Name in Arabic")}
          <input dir="rtl" value={form.nameAr} maxLength={80} onChange={(ev) => set({ nameAr: ev.target.value })} placeholder="خصم 50 ج.م" />
        </label>
        <label>
          {t("Description in English")}
          <input dir="ltr" value={form.descriptionEn} maxLength={400} onChange={(ev) => set({ descriptionEn: ev.target.value })} />
        </label>
        <label>
          {t("Description in Arabic")}
          <input dir="rtl" value={form.descriptionAr} maxLength={400} onChange={(ev) => set({ descriptionAr: ev.target.value })} />
        </label>
      </div>
      <div className="grid-2">
        <label>
          {t("Price (tokens)")}
          <input inputMode="numeric" dir="ltr" value={form.tokens} onChange={(ev) => set({ tokens: ev.target.value })} />
        </label>
        <label>
          {form.kind === "discount" ? t("Takes off (EGP)") : t("Worth to the guest (EGP)")}
          <input inputMode="decimal" dir="ltr" value={form.value} onChange={(ev) => set({ value: ev.target.value })} />
        </label>
        <label>
          {t("Costs you (EGP)")}
          <input inputMode="decimal" dir="ltr" value={form.cost} onChange={(ev) => set({ cost: ev.target.value })} placeholder={form.kind === "discount" ? form.value : ""} />
        </label>
        {form.kind === "discount" && (
          <label>
            {t("Smallest order (EGP)")}
            <input inputMode="decimal" dir="ltr" value={form.minOrder} onChange={(ev) => set({ minOrder: ev.target.value })} placeholder={t("Any")} />
          </label>
        )}
        <label>
          {t("Level needed")}
          <input inputMode="numeric" dir="ltr" value={form.minLevel} onChange={(ev) => set({ minLevel: ev.target.value })} />
        </label>
        <label>
          {t("Times each guest can use it")}
          <input inputMode="numeric" dir="ltr" value={form.perGuestLimit} onChange={(ev) => set({ perGuestLimit: ev.target.value })} placeholder={t("No limit")} />
        </label>
        <label>
          {t("How many to give")}
          <input inputMode="numeric" dir="ltr" value={form.stock} onChange={(ev) => set({ stock: ev.target.value })} placeholder={t("No limit")} />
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
          <select value={form.status} onChange={(ev) => set({ status: ev.target.value as RewardForm["status"] })}>
            <option value="draft">{statusLabel("draft")}</option>
            <option value="published">{statusLabel("published")}</option>
            <option value="archived">{statusLabel("archived")}</option>
          </select>
        </label>
      </div>
      {e && (
        <p className="small">
          {t("Guests earn {tokens} tokens by spending about {spend}. Giving this reward costs you {pct}% of that.", { tokens: tokens.toLocaleString("en-US"), spend: money(e.spendMinor), pct: String(e.costPct) })}
        </p>
      )}
      <div className="row-end">
        <button type="button" className="primary" disabled={busy} onClick={onSave}>
          {t("Save reward")}
        </button>
        <button type="button" onClick={onCancel}>
          {t("Cancel")}
        </button>
      </div>
    </section>
  );
}
