import { useState } from "react";
import type { LoyaltyConfig } from "@crumb/loyalty";
import { api, get } from "../api";
import { t } from "../i18n";
import { dateTime, Loading, money, Notice, useAction, useLoad } from "../ui";
import { configFrom, toForm, type FormProblem, type LoyaltyForm, lp } from "./loyaltyModel";

interface Experiment {
  id: string;
  name: string;
  note: string | null;
  config: LoyaltyConfig;
  shareBp: number;
  status: "draft" | "running" | "ended";
  startedAt: string | null;
  endedAt: string | null;
}
interface Group {
  guests: number;
  orders: number;
  ordersPerGuest: number;
  spendPerGuestMinor: number;
  repeatBp: number;
  tokensIssued: number;
  costBp: number;
  avgMultiplierPct: number;
  redemptions: number;
}
interface Results {
  control: Group | null;
  test: Group | null;
}

const pct = (bp: number) => `${(bp / 100).toFixed(1)}%`;
const plain = (n: number) => String(Math.round(n * 1000) / 1000);
/** Below this many guests in a group, the numbers are mostly luck. */
const FAIR_GROUP = 100;

/** What an experiment changes from the live settings, in words with both values. */
export function experimentChanges(live: LoyaltyConfig, c: LoyaltyConfig): string[] {
  const out: string[] = [];
  if (live.rewardRateBp !== c.rewardRateBp) out.push(`${t("Reward")}: ${plain(live.rewardRateBp / 100)}% → ${plain(c.rewardRateBp / 100)}%`);
  const drop = (x: LoyaltyConfig) => (x.issuance.mode === "milestone" ? money(x.issuance.milestoneMinor) : t("Right after each order"));
  if (drop(live) !== drop(c)) out.push(`${t("Token drops")}: ${drop(live)} → ${drop(c)}`);
  if (live.xpRateMilli !== c.xpRateMilli) out.push(`${t("XP per EGP 1")}: ${plain(live.xpRateMilli / 1000)} → ${plain(c.xpRateMilli / 1000)}`);
  const ladder = (x: LoyaltyConfig) => x.streak.ladderPct.map((p) => `×${plain(p / 100)}`).join(" ");
  if (ladder(live) !== ladder(c)) out.push(`${t("Streak")}: ${ladder(live)} → ${ladder(c)}`);
  if (live.streak.decayPct !== c.streak.decayPct) out.push(`${t("A missed day takes off")}: ${plain(live.streak.decayPct / 100)} → ${plain(c.streak.decayPct / 100)}`);
  if (live.streak.qualifyingMinor !== c.streak.qualifyingMinor) out.push(`${t("Smallest order for a streak (EGP)")}: ${money(live.streak.qualifyingMinor)} → ${money(c.streak.qualifyingMinor)}`);
  if (live.streak.freezesPerMonth !== c.streak.freezesPerMonth) out.push(`${t("Free freezes a month")}: ${live.streak.freezesPerMonth} → ${c.streak.freezesPerMonth}`);
  return out;
}

/**
 * Experiments: try other earning settings on a random share of guests (the same guests for as long
 * as it runs) and compare them with everyone else. One runs at a time; the live settings can't
 * change while it does.
 */
export function LoyaltyExperiments({ live, problemText }: { live: LoyaltyConfig; problemText: (p: FormProblem) => string }) {
  const { data, error, reload } = useLoad(() => get<{ experiments: Experiment[] }>(lp("/loyalty/experiments")), []);
  const [editing, setEditing] = useState<{ id: string | null; name: string; note: string; share: string; form: LoyaltyForm } | null>(null);
  const [results, setResults] = useState<Record<string, Results>>({});
  const action = useAction();
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  const running = data.experiments.find((x) => x.status === "running");

  const startNew = () => setEditing({ id: null, name: "", note: "", share: "20", form: toForm(true, live) });
  const edit = (x: Experiment) => setEditing({ id: x.id, name: x.name, note: x.note ?? "", share: plain(x.shareBp / 100), form: toForm(true, x.config) });
  const save = async () => {
    if (!editing) return;
    const config = configFrom(editing.form, live);
    if (typeof config === "string") return action.setError(problemText(config));
    const share = Number(editing.share.replace(",", "."));
    const body = { name: editing.name, note: editing.note || null, config, shareBp: Math.round(share * 100) };
    const ok = await action.run(() => (editing.id ? api("PUT", lp(`/loyalty/experiments/${editing.id}`), body) : api("POST", lp("/loyalty/experiments"), body)));
    if (ok) {
      setEditing(null);
      await reload();
    }
  };
  const act = async (x: Experiment, what: "start" | "end") => {
    if (await action.run(() => api("POST", lp(`/loyalty/experiments/${x.id}/${what}`), {}))) await reload();
  };
  const loadResults = async (x: Experiment) => {
    const r = await action.run(() => get<Results>(lp(`/loyalty/experiments/${x.id}/results`)));
    if (r) setResults({ ...results, [x.id]: r });
  };
  const setForm = (p: Partial<LoyaltyForm>) => editing && setEditing({ ...editing, form: { ...editing.form, ...p } });

  return (
    <div className="stack">
      <p className="muted">{t("Try other earning settings on a random share of guests and compare them with everyone else. The same guests stay in the test group while it runs. Two guests who spend the same can earn differently while it runs.")}</p>
      <Notice kind="error">{action.error}</Notice>
      {running && <Notice kind="info">{t("“{name}” is running. The live settings can't change until it ends.", { name: running.name })}</Notice>}

      {!editing && (
        <div>
          <button type="button" className="primary" onClick={startNew}>
            {t("New experiment")}
          </button>
        </div>
      )}

      {editing && (
        <section className="card stack">
          <h2>{editing.id ? t("Edit experiment") : t("New experiment")}</h2>
          <div className="grid-2">
            <label>
              {t("Name")}
              <input value={editing.name} maxLength={80} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder={t("Like: 10% back")} />
            </label>
            <label>
              {t("Test group (% of guests)")}
              <input inputMode="decimal" dir="ltr" value={editing.share} onChange={(e) => setEditing({ ...editing, share: e.target.value })} />
              <small className="muted">{t("1 to 50. Everyone else keeps the live settings.")}</small>
            </label>
          </div>
          <label>
            {t("Note (optional)")}
            <input value={editing.note} maxLength={500} onChange={(e) => setEditing({ ...editing, note: e.target.value })} />
          </label>
          <h3>{t("Settings for the test group")}</h3>
          <div className="grid-2">
            <label>
              {t("Reward (%)")}
              <input inputMode="decimal" dir="ltr" value={editing.form.rewardPct} onChange={(e) => setForm({ rewardPct: e.target.value })} />
            </label>
            <label>
              {t("Tokens arrive")}
              <select value={editing.form.mode} onChange={(e) => setForm({ mode: e.target.value as LoyaltyForm["mode"] })}>
                <option value="milestone">{t("At each spending milestone")}</option>
                <option value="immediate">{t("Right after each order")}</option>
              </select>
            </label>
            {editing.form.mode === "milestone" && (
              <label>
                {t("Milestone (EGP spent)")}
                <input inputMode="decimal" dir="ltr" value={editing.form.milestone} onChange={(e) => setForm({ milestone: e.target.value })} />
              </label>
            )}
            <label>
              {t("XP per EGP 1")}
              <input inputMode="decimal" dir="ltr" value={editing.form.xpPerPound} onChange={(e) => setForm({ xpPerPound: e.target.value })} />
            </label>
            <label>
              {t("Multiplier on day 1, 2, 3…")}
              <input dir="ltr" value={editing.form.ladder} onChange={(e) => setForm({ ladder: e.target.value })} />
            </label>
            <label>
              {t("A missed day takes off")}
              <input inputMode="decimal" dir="ltr" value={editing.form.decay} onChange={(e) => setForm({ decay: e.target.value })} />
            </label>
            <label>
              {t("Smallest order for a streak (EGP)")}
              <input inputMode="decimal" dir="ltr" value={editing.form.minOrder} onChange={(e) => setForm({ minOrder: e.target.value })} />
            </label>
            <label>
              {t("Free freezes a month")}
              <input inputMode="numeric" dir="ltr" value={editing.form.freezes} onChange={(e) => setForm({ freezes: e.target.value })} />
            </label>
          </div>
          <small className="muted">{t("Token value, expiry, the loyalty day, levels and ranks stay as the live settings.")}</small>
          <div className="row">
            <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
              {t("Save as draft")}
            </button>
            <button type="button" onClick={() => setEditing(null)}>
              {t("Cancel")}
            </button>
          </div>
        </section>
      )}

      {!data.experiments.length && !editing && <p className="muted">{t("No experiments yet.")}</p>}
      {data.experiments.map((x) => {
        const r = results[x.id];
        const changes = experimentChanges(live, x.config);
        return (
          <section key={x.id} className="card stack">
            <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}>
              <h2><bdi>{x.name}</bdi></h2>
              <span className="pill">{x.status === "draft" ? t("Draft") : x.status === "running" ? t("Running") : t("Ended")}</span>
            </div>
            <p className="muted">
              {t("{share} of guests", { share: `${plain(x.shareBp / 100)}%` })}
              {x.startedAt && ` · ${t("Started {when}", { when: dateTime(x.startedAt) })}`}
              {x.endedAt && ` · ${t("Ended {when}", { when: dateTime(x.endedAt) })}`}
            </p>
            {x.note && <p><bdi>{x.note}</bdi></p>}
            <ul>
              {changes.map((c) => (
                <li key={c}>
                  <bdi>{c}</bdi>
                </li>
              ))}
            </ul>
            <div className="row">
              {x.status === "draft" && (
                <>
                  <button type="button" className="primary" disabled={action.busy || !!running} onClick={() => void act(x, "start")}>
                    {t("Start")}
                  </button>
                  <button type="button" onClick={() => edit(x)}>
                    {t("Edit")}
                  </button>
                </>
              )}
              {x.status !== "draft" && (
                <button type="button" disabled={action.busy} onClick={() => void loadResults(x)}>
                  {r ? t("Refresh results") : t("See results")}
                </button>
              )}
              {x.status === "running" && (
                <button type="button" disabled={action.busy} onClick={() => void act(x, "end")}>
                  {t("End")}
                </button>
              )}
            </div>
            {r?.control && r.test && <ResultsTable control={r.control} test={r.test} />}
          </section>
        );
      })}
    </div>
  );
}

function ResultsTable({ control, test }: { control: Group; test: Group }) {
  const rows: [string, (g: Group) => string][] = [
    [t("Guests who ordered"), (g) => g.guests.toLocaleString("en-US")],
    [t("Orders"), (g) => g.orders.toLocaleString("en-US")],
    [t("Orders per guest"), (g) => g.ordersPerGuest.toFixed(2)],
    [t("Spending per guest"), (g) => money(g.spendPerGuestMinor)],
    [t("Came back"), (g) => pct(g.repeatBp)],
    [t("Tokens given"), (g) => g.tokensIssued.toLocaleString("en-US")],
    [t("Cost as a share of spending"), (g) => pct(g.costBp)],
    [t("Average multiplier"), (g) => `×${(g.avgMultiplierPct / 100).toFixed(2)}`],
    [t("Rewards taken"), (g) => g.redemptions.toLocaleString("en-US")],
  ];
  return (
    <>
      {(control.guests < FAIR_GROUP || test.guests < FAIR_GROUP) && <Notice kind="warning">{t("Fewer than {n} guests in a group: differences this small are mostly luck. Let it run longer.", { n: FAIR_GROUP })}</Notice>}
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th />
              <th>{t("Everyone else")}</th>
              <th>{t("Test group")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, f]) => (
              <tr key={label}>
                <td>{label}</td>
                <td>
                  <bdi dir="ltr">{f(control)}</bdi>
                </td>
                <td>
                  <strong dir="ltr">{f(test)}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
