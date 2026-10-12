import { useState } from "react";
import { useSearchParams } from "react-router";
import { api, get } from "../api";
import { Loading, Notice, dateTime, useAction, useLoad } from "../ui";
import { locale, t, tn, tr } from "../i18n";

/* ----- shapes returned by /api/platform/ops ----- */

interface CostLine {
  menuDelivery: number;
  media: number;
  analytics: number;
  publishing: number;
  fixedShare: number;
  ai: number;
  total: number;
}
interface Costs {
  from: string;
  to: string;
  days: number;
  note: string;
  visits: number;
  visitsMeasured: boolean;
  aiCostRecorded: boolean;
  per1000Visits: number | null;
  total: CostLine;
  branches: { branchId: string; name: string; brandName: string; visits: number; events: number; publishes: number; cost: CostLine; per1000Visits: number | null }[];
  aiJobs: { count: number; costMicroUsd: number; jobs: { id: string; brandId: string; createdAt: string; status: string; model: string | null; costMicroUsd: number }[] };
}
interface Capacity {
  branches: number;
  stressTargets: { menuStartsPerSecond: number; concurrentReaders: number; eventIngestionsPerSecond: number };
  scenarios: { adoption: number; visitsPerDay: number; monthVisits: number; busiestHour: number; peakVisitsPerSecond: number; surgeVisitsPerSecond: number; concurrentReaders: number; monthCostMicroUsd: number; per1000VisitsMicroUsd: number | null }[];
}
interface Availability {
  checks: number;
  failures: number;
  measuredMinutes: number;
  downMinutes: number;
  coverage: number;
  availability: number | null;
  meetsTarget: boolean | null;
  budgetLeftMinutes: number;
  medianLatencyMs: number | null;
  p95LatencyMs: number | null;
  staleChecks: number;
  lastFailure: { at: number; status: number; error: string | null } | null;
}
interface Reliability {
  month: string;
  lastCheckAt: string | null;
  maxPublishLagSeconds: number;
  branches: { branchId: string; name: string; brandName: string; live: boolean; publishes: number; lastPublishedAt: string | null; availability: Availability | null }[];
}
interface PriceList {
  note: string;
  fixedMonthlyMicroUsd: Record<string, number>;
  perVisit: Record<string, number>;
  [k: string]: unknown;
}

/** Money is kept in millionths of a dollar so per-request prices stay exact. */
const usd = (micro: number | null | undefined, digits = 2) => (micro == null ? "—" : `$${(micro / 1e6).toFixed(digits)}`);
const n = (v: number) => v.toLocaleString(locale());
const cairoToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
const shift = (day: string, d: number) => new Date(Date.parse(`${day}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

/** Super admin: what running the platform costs and whether the public menus stay up. */
export function Operations() {
  const [params, setParams] = useSearchParams();
  const today = cairoToday();
  const from = params.get("from") ?? shift(today, -29);
  const to = params.get("to") ?? today;
  const month = params.get("month") ?? today.slice(0, 7);
  const set = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    next.set(k, v);
    setParams(next, { replace: true });
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{t("Running costs and reliability")}</h1>
          <p className="muted">{t("What the platform costs per branch, per 1,000 menu visits and per AI import, and whether guests can always open the menu.")}</p>
        </div>
      </div>
      <Reliability month={month} setMonth={(m) => set("month", m)} />
      <CostSection from={from} to={to} setRange={(f, t) => setParams({ ...Object.fromEntries(params), from: f, to: t }, { replace: true })} />
      <CapacitySection />
      <PriceEditor />
    </>
  );
}

function Reliability({ month, setMonth }: { month: string; setMonth: (m: string) => void }) {
  const { data, error } = useLoad(() => get<Reliability>(`/platform/ops/reliability?month=${month}`), [month]);
  return (
    <section className="analytics-section">
      <div className="page-head">
        <div>
          <h2>{t("Public menu availability")}</h2>
          <p className="muted small">{t("Target: guests can open each branch's menu through its QR link at least 99.9% of the month (about 43 minutes down in 30 days), checked from outside the hosting provider.")}</p>
        </div>
        <input type="month" value={month} max={cairoToday().slice(0, 7)} onChange={(e) => e.target.value && setMonth(e.target.value)} aria-label={t("Month")} className="narrow" />
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {!data ? (
        <Loading />
      ) : (
        <>
          {!data.lastCheckAt ? (
            <Notice kind="warning">{t("No uptime checks have run yet. The checker is built but switched off until you approve where it runs (see the PR). Until then these figures stay empty.")}</Notice>
          ) : (
            <p className="muted small">{t("Last check {time}.", { time: dateTime(data.lastCheckAt) })}</p>
          )}
          <div className="table-scroll">
            <table className="table card">
              <thead>
                <tr>
                  <th>{t("Branch")}</th>
                  <th className="num">{t("Availability")}</th>
                  <th>{t("Target")}</th>
                  <th className="num">{t("Down")}</th>
                  <th className="num">{t("Allowance left")}</th>
                  <th className="num">{t("Load time p95")}</th>
                  <th className="num">{t("Old menu served")}</th>
                  <th>{t("Last publish")}</th>
                </tr>
              </thead>
              <tbody>
                {data.branches.map((b) => {
                  const a = b.availability;
                  return (
                    <tr key={b.branchId}>
                      <td>
                        {b.name}
                        <small className="muted block">{b.brandName}{b.live ? "" : ` · ${t("not published yet")}`}</small>
                      </td>
                      <td className="num">{a?.availability == null ? <span className="muted">{t("No checks")}</span> : `${(a.availability * 100).toFixed(3)}%`}</td>
                      <td>
                        {a?.meetsTarget == null ? (
                          <span className="pill" title={a ? t("Checks cover {pct}% of the month", { pct: Math.round(a.coverage * 100) }) : undefined}>{t("Not enough checks")}</span>
                        ) : a.meetsTarget ? (
                          <span className="pill ok">{t("Met")}</span>
                        ) : (
                          <span className="pill warn">{t("Missed")}</span>
                        )}
                        {a?.lastFailure && <small className="muted block">{t("Last down {time}: {reason}", { time: dateTime(new Date(a.lastFailure.at).toISOString()), reason: a.lastFailure.error ?? a.lastFailure.status })}</small>}
                      </td>
                      <td className="num">{a ? t("{n} min", { n: a.downMinutes }) : "—"}</td>
                      <td className="num">{a ? t("{n} min", { n: a.budgetLeftMinutes }) : "—"}</td>
                      <td className="num">{a?.p95LatencyMs == null ? "—" : t("{n} ms", { n: a.p95LatencyMs })}</td>
                      <td className="num" title={t("A check found the guest page still showing an older version than the one published. Target: new versions show within {n} s.", { n: data.maxPublishLagSeconds })}>
                        {a ? a.staleChecks : "—"}
                      </td>
                      <td>
                        {b.lastPublishedAt ? dateTime(b.lastPublishedAt) : "—"}
                        <small className="muted block">{t("{n} this month", { n: b.publishes })}</small>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function CostSection({ from, to, setRange }: { from: string; to: string; setRange: (f: string, t: string) => void }) {
  const { data, error } = useLoad(() => get<Costs>(`/platform/ops/costs?from=${from}&to=${to}`), [from, to]);
  return (
    <section className="analytics-section">
      <div className="page-head">
        <div>
          <h2>{t("Running cost")}</h2>
          <p className="muted small">{t("Estimated from what each branch used and the price list below. Menu delivery, photos, analytics and AI are kept apart.")}</p>
        </div>
        <div className="toolbar">
          <label className="inline-date">
            {t("From")}
            <input type="date" value={from} max={to} onChange={(e) => e.target.value && setRange(e.target.value, to)} />
          </label>
          <label className="inline-date">
            {t("To")}
            <input type="date" value={to} min={from} max={cairoToday()} onChange={(e) => e.target.value && setRange(from, e.target.value)} />
          </label>
        </div>
      </div>
      {error && <Notice kind="error">{error}</Notice>}
      {!data ? (
        <Loading />
      ) : (
        <>
          <Notice>{tr(data.note)}</Notice>
          {!data.visitsMeasured && <Notice kind="warning">{t("Guest analytics is switched off, so menu visits aren't counted yet and costs aren't shared by visits. Fixed plans are split evenly until it's on.")}</Notice>}
          <div className="kpis">
            <div className="card kpi">
              <p className="kpi-label">{tn(data.days, "Total for {n} day", "Total for {n} days")}</p>
              <p className="kpi-value">{usd(data.total.total)}</p>
            </div>
            <div className="card kpi">
              <p className="kpi-label">{t("Per 1,000 menu visits")}</p>
              <p className="kpi-value">{usd(data.per1000Visits)}</p>
              <p className="muted small">{tn(data.visits, "{count} visit", "{count} visits", { count: n(data.visits) })}</p>
            </div>
            <div className="card kpi">
              <p className="kpi-label">{t("AI imports")}</p>
              <p className="kpi-value">{usd(data.aiJobs.costMicroUsd)}</p>
              <p className="muted small">{data.aiCostRecorded ? tn(data.aiJobs.count, "{n} paid job", "{n} paid jobs") : t("Recorded once AI import is merged")}</p>
            </div>
          </div>
          <div className="table-scroll">
            <table className="table card">
              <thead>
                <tr>
                  <th>{t("Branch")}</th>
                  <th className="num">{t("Visits")}</th>
                  <th className="num">{t("Menu delivery")}</th>
                  <th className="num">{t("Photos")}</th>
                  <th className="num">{t("Analytics")}</th>
                  <th className="num">{t("Publishing")}</th>
                  <th className="num">{t("Share of plans")}</th>
                  <th className="num">{t("AI")}</th>
                  <th className="num">{t("Total")}</th>
                  <th className="num">{t("Per 1,000 visits")}</th>
                </tr>
              </thead>
              <tbody>
                {data.branches.map((b) => (
                  <tr key={b.branchId}>
                    <td>
                      {b.name}
                      <small className="muted block">{b.brandName}</small>
                    </td>
                    <td className="num">{n(b.visits)}</td>
                    <td className="num">{usd(b.cost.menuDelivery, 3)}</td>
                    <td className="num">{usd(b.cost.media, 3)}</td>
                    <td className="num">{usd(b.cost.analytics, 3)}</td>
                    <td className="num">{usd(b.cost.publishing, 3)}</td>
                    <td className="num">{usd(b.cost.fixedShare)}</td>
                    <td className="num">{usd(b.cost.ai)}</td>
                    <td className="num"><strong>{usd(b.cost.total)}</strong></td>
                    <td className="num">{usd(b.per1000Visits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.aiJobs.jobs.length > 0 && (
            <>
              <h3>{t("AI import jobs")}</h3>
              <table className="table card">
                <thead>
                  <tr>
                    <th>{t("When")}</th>
                    <th>{t("Model")}</th>
                    <th>{t("Result")}</th>
                    <th className="num">{t("Cost")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.aiJobs.jobs.map((j) => (
                    <tr key={j.id}>
                      <td>{dateTime(j.createdAt)}</td>
                      <td>{j.model ?? "—"}</td>
                      <td>{j.status}</td>
                      <td className="num">{usd(j.costMicroUsd, 3)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      )}
    </section>
  );
}

function CapacitySection() {
  const { data, error } = useLoad(() => get<Capacity>("/platform/ops/capacity"), []);
  return (
    <section className="analytics-section">
      <h2>{t("At 1.5 million visits a year")}</h2>
      <p className="muted small">
        {t("The PRD's planning figure, at three levels of guests actually scanning. Busiest hour assumed 20:00 to 21:00 Cairo time, and a surge day twice as busy as average, until the pilot measures real hours.")}
        {data && ` ${tn(data.branches, "Monthly cost assumes today's {n} branch.", "Monthly cost assumes today's {n} branches.")}`}
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      {!data ? (
        <Loading />
      ) : (
        <div className="table-scroll">
          <table className="table card">
            <thead>
              <tr>
                <th>{t("Guests scanning")}</th>
                <th className="num">{t("Visits a day")}</th>
                <th className="num">{t("Visits a month")}</th>
                <th className="num">{t("Busiest-hour visits a second")}</th>
                <th className="num">{t("Readers at once on a surge day")}</th>
                <th className="num">{t("Estimated monthly cost")}</th>
                <th className="num">{t("Per 1,000 visits")}</th>
              </tr>
            </thead>
            <tbody>
              {data.scenarios.map((s) => (
                <tr key={s.adoption}>
                  <td>{Math.round(s.adoption * 100)}%</td>
                  <td className="num">{n(s.visitsPerDay)}</td>
                  <td className="num">{n(s.monthVisits)}</td>
                  <td className="num">{s.peakVisitsPerSecond}</td>
                  <td className="num">{n(s.concurrentReaders)}</td>
                  <td className="num">{usd(s.monthCostMicroUsd)}</td>
                  <td className="num">{usd(s.per1000VisitsMicroUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">
            {t("The load test runs well above this: {opens} menu opens a second, {readers} readers at once and {batches} analytics batches a second.", {
              opens: data.stressTargets.menuStartsPerSecond,
              readers: n(data.stressTargets.concurrentReaders),
              batches: data.stressTargets.eventIngestionsPerSecond,
            })}
          </p>
        </div>
      )}
    </section>
  );
}

const PER_VISIT_LABELS: Record<string, string> = {
  workerRequests: "Requests to the menu server",
  kvReads: "Menu lookups (KV reads)",
  r2ClassB: "Menu file reads (R2)",
  eventBatches: "Analytics batches",
  queueOperations: "Queue operations",
  analyticsRows: "Analytics events stored",
  analyticsEngineDataPoints: "Served-menu counts",
  mediaBytes: "Photo bytes",
};

/** The fixed plans and the usage per visit behind the estimate. Other prices keep their defaults. */
function PriceEditor() {
  const { data, error, setData } = useLoad(() => get<{ prices: PriceList }>("/platform/ops/prices"), []);
  const save = useAction();
  const [fixed, setFixed] = useState<[string, string][] | null>(null);
  const [perVisit, setPerVisit] = useState<Record<string, string> | null>(null);
  const [saved, setSaved] = useState(false);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  const rows = fixed ?? Object.entries(data.prices.fixedMonthlyMicroUsd).map(([k, v]) => [k, String(v / 1e6)] as [string, string]);
  const pv = perVisit ?? Object.fromEntries(Object.entries(data.prices.perVisit).map(([k, v]) => [k, String(v)]));
  const submit = async () => {
    setSaved(false);
    const body = {
      ...data.prices,
      fixedMonthlyMicroUsd: Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), Math.round(Number(v) * 1e6)])),
      perVisit: Object.fromEntries(Object.entries(pv).map(([k, v]) => [k, Number(v)])),
    };
    const r = await save.run(() => api<{ prices: PriceList }>("PUT", "/platform/ops/prices", body));
    if (r) {
      setData(r);
      setFixed(null);
      setPerVisit(null);
      setSaved(true);
    }
  };
  return (
    <section className="analytics-section">
      <h2>{t("Price list")}</h2>
      <p className="muted small">{t("Monthly plans are shared between branches by visits. Replace them with real invoice amounts once the accounts exist. Usage per visit comes from the load test.")}</p>
      <div className="grid-2">
        <fieldset>
          <legend>{t("Fixed monthly charges (US$)")}</legend>
          <div className="stack">
            {rows.map(([k, v], i) => (
              <div key={i} className="toolbar" style={{ marginBottom: 0 }}>
                <input value={k} aria-label={t("Charge")} onChange={(e) => setFixed(rows.map((r, j) => (j === i ? [e.target.value, r[1]] : r)))} />
                <input value={v} aria-label={t("US dollars a month")} inputMode="decimal" className="narrow" onChange={(e) => setFixed(rows.map((r, j) => (j === i ? [r[0], e.target.value] : r)))} />
              </div>
            ))}
            <button className="ghost" onClick={() => setFixed([...rows, ["", "0"]])}>
              {t("Add a charge")}
            </button>
          </div>
        </fieldset>
        <fieldset>
          <legend>{t("Usage per menu visit")}</legend>
          <div className="stack">
            {Object.entries(pv).map(([k, v]) => (
              <label key={k}>
                {PER_VISIT_LABELS[k] ? t(PER_VISIT_LABELS[k]!) : k}
                <input value={v} inputMode="decimal" onChange={(e) => setPerVisit({ ...pv, [k]: e.target.value })} />
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      {save.error && <Notice kind="error">{save.error}</Notice>}
      {saved && <Notice kind="success">{t("Saved. The estimates above use the new prices next time they load.")}</Notice>}
      <div className="row-end">
        <button className="primary" disabled={save.busy} onClick={() => void submit()}>
          {t("Save price list")}
        </button>
      </div>
    </section>
  );
}
