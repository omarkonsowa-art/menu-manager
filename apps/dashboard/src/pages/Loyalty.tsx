import { useEffect, useState } from "react";
import type { LoyaltyConfig } from "@crumb/loyalty";
import { api, get } from "../api";
import { lang, t } from "../i18n";
import { useSession } from "../session";
import { dateTime, Loading, money, Notice, useAction, useLoad } from "../ui";
import { LoyaltyBadges } from "./LoyaltyBadges";
import { LoyaltyStamps } from "./LoyaltyStamps";
import { LoyaltyChallenges } from "./LoyaltyChallenges";
import { LoyaltyDesk } from "./LoyaltyDesk";
import { LoyaltyRewards } from "./LoyaltyRewards";
import { LoyaltySimulator } from "./LoyaltySimulator";
import { LoyaltyAnalytics } from "./LoyaltyAnalytics";
import { LoyaltyExperiments } from "./LoyaltyExperiments";
import { changedFields, configFrom, lp, setLoyaltyProgram, times, toForm, type FormProblem, type LoyaltyForm } from "./loyaltyModel";

interface Version {
  version: number;
  enabled: boolean;
  config: LoyaltyConfig;
  note: string | null;
  createdAt: string;
}
interface Program {
  id: string;
  name: string;
  brands: { id: string; nameEn: string; nameAr: string }[];
}
interface ConfigAnswer {
  current: Version | null;
  defaults: LoyaltyConfig;
  history: (Version & { actorKind: string; actorId: string })[];
}

const problem = (p: FormProblem) =>
  ({
    rewardPct: t("The reward is a percent from 0 to 50, with up to 2 decimals"),
    tokenValue: t("A token must be worth at least EGP 0.01"),
    milestone: t("Tokens drop every EGP 1 or more of spending"),
    validity: t("Tokens last 1 to 120 months, or leave it empty for never"),
    xpPerPound: t("Type the XP per pound, like 1"),
    ladder: t("Type the streak multipliers by day, like 1, 1.25, 1.5: from ×1 up, never going down"),
    decay: t("Type what a missed day takes off the multiplier, like 0.5"),
    minOrder: t("Type the smallest order that keeps a streak, in pounds"),
    freezes: t("Freezes are a whole number from 0 to 31"),
    dayEnds: t("The day ends between 00:00 and 12:00, like 05:00"),
    piecePoints: t("Points for a piece is a whole number, 1 or more"),
    piecesPerStamp: t("A stamp has 2 to 24 pieces"),
  })[p];

/**
 * Loyalty settings (Crumb Loyalty): what guests get back, XP, the day streak and when the loyalty
 * day ends. Each save is a new version; orders keep the version they earned under, so a change only
 * affects orders from now on. Levels and ranks follow the launch table for now.
 */
export function Loyalty() {
  const { can } = useSession();
  const tabs = [
    { key: "settings", label: t("Settings"), show: can("loyalty.manage") },
    { key: "analytics", label: t("Analytics"), show: can("loyalty.manage") },
    { key: "experiments", label: t("Experiments"), show: can("loyalty.manage") },
    { key: "rewards", label: t("Rewards"), show: can("loyalty.manage") },
    { key: "stamps", label: t("Stamps"), show: can("loyalty.manage") },
    { key: "badges", label: t("Badges"), show: can("loyalty.manage") },
    { key: "challenges", label: t("Challenges"), show: can("loyalty.manage") },
    { key: "desk", label: t("Till and corrections"), show: can("loyalty.redeem") || (can("loyalty.adjust") && can("customers.view")) },
  ].filter((x) => x.show);
  const [tab, setTab] = useState(tabs[0]?.key ?? "settings");
  // Each brand runs its own program; with more than one brand, staff pick which one they're working on.
  const programs = useLoad(() => get<{ programs: Program[] }>("/loyalty/programs").catch(() => ({ programs: [] as Program[] })), []);
  const list = programs.data?.programs ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  const program = picked && list.some((p) => p.id === picked) ? picked : (list[0]?.id ?? null);
  setLoyaltyProgram(program);
  useEffect(() => () => setLoyaltyProgram(null), []);
  const brandName = (p: Program) => p.brands.map((b) => (lang() === "ar" ? b.nameAr : b.nameEn)).join(" + ") || p.name;
  if (!programs.data) return <Loading />;
  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>{t("Loyalty")}</h1>
          <p className="muted">{t("Guests earn XP and tokens on every delivered or completed order, matched by phone number, including phone and WhatsApp orders.")}</p>
        </div>
      </div>
      {list.length > 1 && (
        <div className="loyalty-brand">
          <label htmlFor="loyalty-brand">{t("Brand")}</label>
          <select id="loyalty-brand" value={program ?? ""} onChange={(e) => setPicked(e.target.value)}>
            {list.map((p) => (
              <option key={p.id} value={p.id}>
                {brandName(p)}
              </option>
            ))}
          </select>
          <small className="muted">{t("Each brand has its own settings, rewards and guest balances.")}</small>
        </div>
      )}
      {tabs.length > 1 && (
        <div className="tabs" role="tablist">
          {tabs.map((x) => (
            <button key={x.key} role="tab" aria-selected={tab === x.key} className={tab === x.key ? "on" : ""} onClick={() => setTab(x.key)}>
              {x.label}
            </button>
          ))}
        </div>
      )}
      <div className="stack" key={program ?? "first"}>
        {tab === "settings" && can("loyalty.manage") && <LoyaltySettings />}
        {tab === "analytics" && <LoyaltyAnalytics />}
        {tab === "experiments" && <ExperimentsTab />}
        {tab === "rewards" && <LoyaltyRewards />}
        {tab === "stamps" && <LoyaltyStamps />}
        {tab === "badges" && <LoyaltyBadges />}
        {tab === "challenges" && <LoyaltyChallenges />}
        {tab === "desk" && <LoyaltyDesk />}
      </div>
    </div>
  );
}

/** Experiments need the live settings: what the test group's settings start from and are compared with. */
function ExperimentsTab() {
  const { data, error } = useLoad(() => get<ConfigAnswer>(lp("/loyalty/config")), []);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  if (!data.current?.enabled) return <Notice kind="info">{t("Switch the program on before testing settings.")}</Notice>;
  return <LoyaltyExperiments live={data.current.config} problemText={problem} />;
}

function LoyaltySettings() {
  const { data, error, reload } = useLoad(() => get<ConfigAnswer>(lp("/loyalty/config")), []);
  const [form, setForm] = useState<LoyaltyForm | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  useEffect(() => {
    if (data) setForm(toForm(data.current?.enabled ?? false, data.current?.config ?? data.defaults));
  }, [data]);

  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data || !form) return <Loading />;
  const base = data.current?.config ?? data.defaults;
  const set = (p: Partial<LoyaltyForm>) => {
    setSaved(null);
    setForm({ ...form, ...p });
  };
  const config = configFrom(form, base);
  const example = typeof config === "string" ? null : config;

  const save = async () => {
    if (typeof config === "string") return action.setError(problem(config));
    if (await action.run(() => api("PUT", lp("/loyalty/config"), { enabled: form.enabled, config, note: form.note.trim() || null }))) {
      setSaved(form.enabled ? t("Saved as a new version. Orders from now on earn with these settings.") : t("Saved. The program is off: orders don't earn anything."));
      await reload();
    }
  };

  const ar = lang() === "ar";
  return (
    <div className="stack">
      {!data.current && <Notice kind="info">{t("These are the suggested launch settings. Nothing earns until you switch the program on and save.")}</Notice>}
      <Notice kind="success">{saved}</Notice>
      <Notice kind="error">{action.error}</Notice>

      <section className="card stack">
        <label className="check">
          <input type="checkbox" checked={form.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
          <strong>{t("The program is on")}</strong>
        </label>
        <label className="check">
          <input type="checkbox" checked={form.excludeDeliveryFee} onChange={(e) => set({ excludeDeliveryFee: e.target.checked })} />
          {t("Leave the delivery fee out of eligible spending")}
        </label>
        <small className="muted">{t("Eligible spending is the food after discounts and after any tokens spent.")}</small>
      </section>

      <section className="card stack">
        <h2>{t("Tokens")}</h2>
        <div className="grid-2">
          <label>
            {t("Reward (%)")}
            <input inputMode="decimal" dir="ltr" value={form.rewardPct} onChange={(e) => set({ rewardPct: e.target.value })} />
          </label>
          <label>
            {t("One token takes off (EGP)")}
            <input inputMode="decimal" dir="ltr" value={form.tokenValue} onChange={(e) => set({ tokenValue: e.target.value })} />
          </label>
          <label>
            {t("Tokens arrive")}
            <select value={form.mode} onChange={(e) => set({ mode: e.target.value as LoyaltyForm["mode"] })}>
              <option value="milestone">{t("At each spending milestone")}</option>
              <option value="immediate">{t("Right after each order")}</option>
            </select>
          </label>
          {form.mode === "milestone" && (
            <label>
              {t("Milestone (EGP spent)")}
              <input inputMode="decimal" dir="ltr" value={form.milestone} onChange={(e) => set({ milestone: e.target.value })} />
            </label>
          )}
          <label>
            {t("Tokens last (months)")}
            <input inputMode="numeric" dir="ltr" value={form.validity} onChange={(e) => set({ validity: e.target.value })} placeholder={t("Never")} />
          </label>
        </div>
        <small className="muted">{t("Spending that hasn't reached a milestone carries over to the next order.")}</small>
      </section>

      <section className="card stack">
        <h2>{t("XP and day streak")}</h2>
        <div className="grid-2">
          <label>
            {t("XP per EGP 1")}
            <input inputMode="decimal" dir="ltr" value={form.xpPerPound} onChange={(e) => set({ xpPerPound: e.target.value })} />
          </label>
          <label>
            {t("Smallest order for a streak (EGP)")}
            <input inputMode="decimal" dir="ltr" value={form.minOrder} onChange={(e) => set({ minOrder: e.target.value })} />
          </label>
          <label>
            {t("Multiplier on day 1, 2, 3…")}
            <input dir="ltr" value={form.ladder} onChange={(e) => set({ ladder: e.target.value })} />
          </label>
          <label>
            {t("A missed day takes off")}
            <input inputMode="decimal" dir="ltr" value={form.decay} onChange={(e) => set({ decay: e.target.value })} />
          </label>
          <label>
            {t("Free freezes a month")}
            <input inputMode="numeric" dir="ltr" value={form.freezes} onChange={(e) => set({ freezes: e.target.value })} />
          </label>
          <label>
            {t("The loyalty day ends at")}
            <input dir="ltr" value={form.dayEnds} onChange={(e) => set({ dayEnds: e.target.value })} placeholder="00:00" />
            <small className="muted">{t("Cairo time. 05:00 counts a 2 AM order as the day before.")}</small>
          </label>
        </div>
      </section>

      {example && (
        <p className="muted">
          {t("Example: an EGP 200 order earns {xp} XP on day 1 and {top} XP at the top of a streak, and adds {tokens} in tokens.", {
            xp: Math.floor((200 * example.xpRateMilli) / 1000).toLocaleString("en-US"),
            top: Math.floor((200 * example.xpRateMilli * example.streak.ladderPct[example.streak.ladderPct.length - 1]!) / 100_000).toLocaleString("en-US"),
            tokens: money(Math.floor((20_000 * example.rewardRateBp) / 10_000)),
          })}
        </p>
      )}

      <section className="card stack">
        <h2>{t("Stamp passport")}</h2>
        <div className="grid-2">
          <label>
            {t("Points for each piece")}
            <input inputMode="numeric" dir="ltr" value={form.piecePoints} onChange={(e) => set({ piecePoints: e.target.value })} />
          </label>
          <label>
            {t("Pieces in a stamp")}
            <input inputMode="numeric" dir="ltr" value={form.piecesPerStamp} onChange={(e) => set({ piecesPerStamp: e.target.value })} />
          </label>
        </div>
        <small className="muted">{t("Points are lifetime XP. Pieces never go back, even after a refund. Pick the stamps on the Stamps tab.")}</small>
      </section>

      <LoyaltySimulator config={example} problem={typeof config === "string" ? problem(config) : null} />

      <section className="card stack">
        <label>
          {t("Note for this version (optional)")}
          <input value={form.note} maxLength={500} onChange={(e) => set({ note: e.target.value })} placeholder={t("Like: Ramadan streak boost")} />
        </label>
        <div>
          <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
            {t("Save as a new version")}
          </button>
        </div>
      </section>

      <section className="card stack">
        <h2>{t("Levels and ranks")}</h2>
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th>{t("Rank")}</th>
                <th>{t("From level")}</th>
                <th>{t("XP to get there")}</th>
              </tr>
            </thead>
            <tbody>
              {base.ranks.map((r) => (
                <tr key={r.key}>
                  <td>
                    <span className="pill" style={{ background: r.color, color: isLight(r.color) ? "#14110F" : "#FFFBF0" }}>
                      {ar ? r.name.ar : r.name.en}
                    </span>
                  </td>
                  <td dir="ltr">{r.fromLevel}</td>
                  <td dir="ltr">{(base.levelThresholds[r.fromLevel - 1] ?? 0).toLocaleString("en-US")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <small className="muted">{t("{n} levels. Level and rank changes come with the achievements update.", { n: base.levelThresholds.length })}</small>
      </section>

      <section className="card stack">
        <h2>{t("Version history")}</h2>
        {!data.history.length && <p className="muted">{t("Nothing saved yet.")}</p>}
        {data.history.length > 0 && (
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th>{t("Version")}</th>
                  <th>{t("Saved")}</th>
                  <th>{t("Program")}</th>
                  <th>{t("Reward")}</th>
                  <th>{t("Streak")}</th>
                  <th>{t("Changed")}</th>
                  <th>{t("Note")}</th>
                </tr>
              </thead>
              <tbody>
                {data.history.map((v, i) => {
                  const prev = data.history[i + 1]?.config ?? null;
                  const changed = changedFields(prev, v.config);
                  return (
                    <tr key={v.version}>
                      <td dir="ltr">v{v.version}</td>
                      <td>{dateTime(v.createdAt)}</td>
                      <td>{v.enabled ? <span className="pill">{t("On")}</span> : <span className="pill warn">{t("Off")}</span>}</td>
                      <td dir="ltr">{`${v.config.rewardRateBp / 100}%`}</td>
                      <td dir="ltr">{v.config.streak.ladderPct.map(times).join(" ")}</td>
                      <td>{prev ? (changed.length ? changed.map((c) => t(c)).join(", ") : t("No rule changes")) : t("First version")}</td>
                      <td>{v.note ?? ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

/** Dark text on light rank colors, light text on dark ones. */
function isLight(hex: string) {
  const n = parseInt(hex.replace("#", ""), 16);
  if (Number.isNaN(n)) return true;
  return 0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150;
}
