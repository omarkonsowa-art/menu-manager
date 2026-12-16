import { useState } from "react";
import type { LoyaltyConfig, SimulationResult } from "@crumb/loyalty";
import { lp } from "./loyaltyModel";
import { api } from "../api";
import { lang, t } from "../i18n";
import { money, Notice, useAction } from "../ui";

interface Simulation {
  from: string;
  to: string;
  trimmed: boolean;
  draft: SimulationResult;
  current: SimulationResult | null;
}

const PERIODS = [
  { days: 90, label: () => t("Last 3 months") },
  { days: 182, label: () => t("Last 6 months") },
  { days: 365, label: () => t("Last 12 months") },
  { days: 730, label: () => t("Last 2 years") },
];

const whole = (n: number) => n.toLocaleString("en-US");
const pct = (bp: number) => `${(bp / 100).toFixed(1)}%`;

/**
 * The program simulator on the settings tab: the settings as typed, replayed on the real orders of a
 * period, next to the saved settings on the same orders. Nothing is saved.
 */
export function LoyaltySimulator({ config, problem }: { config: LoyaltyConfig | null; problem: string | null }) {
  const [days, setDays] = useState(365);
  const [result, setResult] = useState<Simulation | null>(null);
  const action = useAction();
  const run = async () => {
    if (!config) return action.setError(problem);
    const r = await action.run(() => api<Simulation>("POST", lp("/loyalty/simulate"), { config, days }));
    if (r) setResult(r);
  };

  const ar = lang() === "ar";
  const d = result?.draft;
  const c = result?.current;
  const rows: { label: string; now: (s: SimulationResult) => string; diff?: (a: SimulationResult, b: SimulationResult) => string }[] = [
    { label: t("Guests with orders"), now: (s) => whole(s.guests) },
    { label: t("Orders"), now: (s) => whole(s.orders) },
    { label: t("Spending that earns"), now: (s) => money(s.eligibleMinor) },
    { label: t("XP given"), now: (s) => whole(s.xp), diff: (a, b) => signedPct(a.xp, b.xp) },
    { label: t("Tokens given"), now: (s) => whole(s.tokensIssued), diff: (a, b) => signedPct(a.tokensIssued, b.tokensIssued) },
    { label: t("What those tokens are worth"), now: (s) => money(s.tokenCostMinor), diff: (a, b) => signedPct(a.tokenCostMinor, b.tokenCostMinor) },
    { label: t("Cost as a share of spending"), now: (s) => pct(s.costBp) },
    { label: t("Earned, not released yet"), now: (s) => money(s.pendingMinor) },
    { label: t("Orders with a streak boost"), now: (s) => pct(s.boostedBp) },
    { label: t("Average multiplier"), now: (s) => `×${(s.avgMultiplierPct / 100).toFixed(2)}` },
    { label: t("Middle guest's level"), now: (s) => whole(s.medianLevel) },
    { label: t("Stamp pieces collected"), now: (s) => whole(s.stampPieces ?? 0) },
    { label: t("Stamps finished"), now: (s) => whole(s.stampsCompleted ?? 0) },
  ];

  return (
    <section className="card stack">
      <h2>{t("Try these settings on past orders")}</h2>
      <p className="muted">{t("Replays your real orders with the settings above and next to the saved ones. Nothing is saved and no guest is touched.")}</p>
      <div className="row">
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label={t("Period")}>
          {PERIODS.map((p) => (
            <option key={p.days} value={p.days}>
              {p.label()}
            </option>
          ))}
        </select>
        <button type="button" disabled={action.busy} onClick={() => void run()}>
          {action.busy ? t("Working it out…") : t("Try it")}
        </button>
      </div>
      <Notice kind="error">{action.error}</Notice>
      {result && d && (
        <>
          {!d.orders && <Notice kind="info">{t("No orders with a guest on them in this period yet.")}</Notice>}
          {result.trimmed && <Notice kind="warning">{t("That's a lot of orders: only the newest 200,000 are counted.")}</Notice>}
          <div className="table-scroll">
            <table className="table">
              <thead>
                <tr>
                  <th />
                  {c && <th>{t("Saved settings")}</th>}
                  <th>{t("These settings")}</th>
                  {c && <th>{t("Change")}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.label}>
                    <td>{r.label}</td>
                    {c && <td><bdi dir="ltr">{r.now(c)}</bdi></td>}
                    <td>
                      <strong dir="ltr">{r.now(d)}</strong>
                    </td>
                    {c && <td><bdi dir="ltr">{r.diff ? r.diff(d, c) : ""}</bdi></td>}
                  </tr>
                ))}
                {d.ranks.map((rank, i) => (
                  <tr key={rank.key}>
                    <td>{t("Guests at {rank}", { rank: ar ? rank.name.ar : rank.name.en })}</td>
                    {c && <td>{whole(c.ranks[i]?.guests ?? 0)}</td>}
                    <td>
                      <strong>{whole(rank.guests)}</strong>
                    </td>
                    {c && <td />}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <small className="muted">{t("Orders only: badge and challenge XP, corrections and spent tokens are left out. Tokens are counted at full value, as if every one gets spent.")}</small>
        </>
      )}
    </section>
  );
}

/** "+12%", "−5%", "0%" from the saved to the draft value. */
function signedPct(draft: number, saved: number): string {
  if (saved === draft) return "0%";
  if (!saved) return "—";
  const p = Math.round(((draft - saved) / saved) * 100);
  return `${p > 0 ? "+" : p < 0 ? "−" : ""}${Math.abs(p)}%`;
}
