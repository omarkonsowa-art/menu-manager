import { lp } from "./loyaltyModel";
import { useState } from "react";
import { get } from "../api";
import { lang, t } from "../i18n";
import { Loading, money, Notice, useLoad } from "../ui";

interface Analytics {
  days: number;
  enabled: boolean;
  guests: { members: number; joined: number; active: number; repeat: number; onStreak: number; ranks: { key: string; name: { en: string; ar: string }; color: string; guests: number }[] };
  orders: { loyalty: number; all: number; withGuest: number; eligibleMinor: number; avgMultiplierPct: number; boosted: number };
  xp: { orders: number; bonus: number; adjusted: number };
  tokens: { issued: number; adjusted: number; spent: number; expired: number; outstanding: number; outstandingMinor: number; tokenValueMinor: number };
  redemptions: { count: number; guests: number; valueMinor: number; costMinor: number; top: { rewardId: string | null; name: { en: string; ar: string } | null; count: number; tokens: number }[] };
  badges: number;
  challenges: number;
}

const PERIODS = [7, 30, 90, 365];
const n = (v: number) => v.toLocaleString("en-US");
const share = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "—");

/**
 * Loyalty analytics: how many guests the program reaches and brings back, what it gave and what was
 * spent, and the tokens still in wallets (what the restaurant owes if all are spent).
 */
export function LoyaltyAnalytics() {
  const [days, setDays] = useState(30);
  const { data, error } = useLoad(() => get<Analytics>(lp(`/loyalty/analytics?days=${days}`)), [days]);
  const ar = lang() === "ar";
  if (error) return <Notice kind="error">{error}</Notice>;
  return (
    <div className="stack">
      <div className="row">
        <select value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label={t("Period")}>
          {PERIODS.map((d) => (
            <option key={d} value={d}>
              {t("Last {n} days", { n: d })}
            </option>
          ))}
        </select>
      </div>
      {!data ? (
        <Loading />
      ) : (
        <>
          {!data.enabled && <Notice kind="info">{t("The program is off, so nothing new is earned. Numbers below are what was earned while it was on.")}</Notice>}

          <section className="stack">
            <h2>{t("Guests")}</h2>
            <div className="kpis">
              <Kpi label={t("Guests who ordered")} value={n(data.guests.active)} hint={t("{n} members in all, {joined} new in this period", { n: n(data.guests.members), joined: n(data.guests.joined) })} />
              <Kpi label={t("Came back")} value={share(data.guests.repeat, data.guests.active)} hint={t("{n} ordered more than once", { n: n(data.guests.repeat) })} />
              <Kpi label={t("On a streak now")} value={n(data.guests.onStreak)} hint={t("Two days or more in a row, up to yesterday")} />
              <Kpi label={t("Orders from members")} value={share(data.orders.loyalty, data.orders.all)} hint={t("{n} of {all} orders", { n: n(data.orders.loyalty), all: n(data.orders.all) })} />
            </div>
          </section>

          <section className="stack">
            <h2>{t("Tokens")}</h2>
            <div className="kpis">
              <Kpi label={t("Tokens given")} value={n(data.tokens.issued)} hint={t("Worth {m}", { m: money(data.tokens.issued * data.tokens.tokenValueMinor) })} />
              <Kpi label={t("Tokens spent")} value={n(data.tokens.spent)} hint={t("{share} of what was given", { share: share(data.tokens.spent, data.tokens.issued) })} />
              <Kpi label={t("Tokens expired")} value={n(data.tokens.expired)} />
              <Kpi label={t("In wallets now")} value={money(data.tokens.outstandingMinor)} hint={t("{n} tokens: what it costs if every one is spent", { n: n(data.tokens.outstanding) })} />
            </div>
          </section>

          <section className="stack">
            <h2>{t("Rewards taken")}</h2>
            <div className="kpis">
              <Kpi label={t("Rewards taken")} value={n(data.redemptions.count)} hint={t("By {n} guests", { n: n(data.redemptions.guests) })} />
              <Kpi label={t("Value to guests")} value={money(data.redemptions.valueMinor)} />
              <Kpi label={t("Badges unlocked")} value={n(data.badges)} />
              <Kpi label={t("Challenges done")} value={n(data.challenges)} />
            </div>
            {data.redemptions.top.length > 0 && (
              <div className="table-scroll">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{t("Most taken")}</th>
                      <th>{t("Times")}</th>
                      <th>{t("Tokens")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.redemptions.top.map((r) => (
                      <tr key={r.rewardId ?? "gone"}>
                        <td>{r.name ? (ar ? r.name.ar || r.name.en : r.name.en) : t("A deleted reward")}</td>
                        <td>{n(r.count)}</td>
                        <td>{n(r.tokens)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="stack">
            <h2>{t("XP and streaks")}</h2>
            <div className="kpis">
              <Kpi label={t("XP from orders")} value={n(data.xp.orders)} />
              <Kpi label={t("XP from badges and challenges")} value={n(data.xp.bonus)} />
              <Kpi label={t("Orders with a streak boost")} value={share(data.orders.boosted, data.orders.loyalty)} hint={t("Average ×{m}", { m: (data.orders.avgMultiplierPct / 100).toFixed(2) })} />
              <Kpi label={t("Spending that earns")} value={money(data.orders.eligibleMinor)} />
            </div>
          </section>

          <section className="card stack">
            <h2>{t("Members by rank")}</h2>
            <div className="stack">
              {data.guests.ranks.map((r) => {
                const max = Math.max(1, ...data.guests.ranks.map((x) => x.guests));
                return (
                  <div key={r.key} style={{ display: "grid", gridTemplateColumns: "120px 1fr 60px", alignItems: "center", gap: 12 }}>
                    <span>{ar ? r.name.ar : r.name.en}</span>
                    <span style={{ display: "block", background: "var(--line, #e5e5e5)", borderRadius: 4, height: 12 }}>
                      <span style={{ display: "block", width: `${(r.guests / max) * 100}%`, minWidth: r.guests ? 4 : 0, height: 12, borderRadius: 4, background: r.color }} />
                    </span>
                    <span style={{ textAlign: "end" }}>{n(r.guests)}</span>
                  </div>
                );
              })}
            </div>
          </section>
          <small className="muted">{t("Tokens given and spent are counted when it happened; orders by when they were placed.")}</small>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card kpi">
      <p className="kpi-label">{label}</p>
      <p className="kpi-value">
        <bdi>{value}</bdi>
      </p>
      {hint && <p className="muted small">{hint}</p>}
    </div>
  );
}
