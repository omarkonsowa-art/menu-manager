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
  database: number;
  fixedShare: number;
  ai: number;
  total: number;
}
interface DatabaseCost {
  plan: string;
  awakeHours: number;
  computeHours: number;
  storageGb: number;
  measured: boolean;
  computeMicroUsd: number;
  storageMicroUsd: number;
  totalMicroUsd: number;
  freeComputeUsed: number | null;
}
interface Costs {
  from: string;
  to: string;
  days: number;
  note: string;
  visits: number;
  visitsMeasured: boolean;
  visitsSource: "analytics" | "served" | "none";
  servedError: string | null;
  database: DatabaseCost;
  neon: { periodStart: string | null; periodEnd: string | null; computeHours: number; activeHours: number; storageGb: number; error: string | null; bill?: DatabaseCost } | null;
  sources: { cloudflare: boolean; neon: boolean };
  egpPerUsd: number;
  units: Record<string, number>;
  aiCostRecorded: boolean;
  per1000Visits: number | null;
  total: CostLine;
  branches: { branchId: string; name: string; brandName: string; visits: number; events: number; publishes: number; cost: CostLine; per1000Visits: number | null }[];
  aiJobs: { count: number; costMicroUsd: number; jobs: { id: string; brandId: string; createdAt: string; status: string; model: string | null; costMicroUsd: number }[] };
}
interface Capacity {
  branches: number;
  stressTargets: { menuStartsPerSecond: number; concurrentReaders: number; eventIngestionsPerSecond: number };
  egpPerUsd: number;
  scenarios: {
    adoption: number;
    visitsPerDay: number;
    monthVisits: number;
    busiestHour: number;
    peakVisitsPerSecond: number;
    surgeVisitsPerSecond: number;
    concurrentReaders: number;
    monthCostMicroUsd: number;
    per1000VisitsMicroUsd: number | null;
    analyticsOn: { monthCostMicroUsd: number; per1000VisitsMicroUsd: number | null; databaseAwakeHours: number };
  }[];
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
  database: Record<string, number>;
  egpPerUsd: number;
  [k: string]: unknown;
}

/** Money is kept in millionths of a dollar so per-request prices stay exact. */
const usd = (micro: number | null | undefined, digits = 2) => (micro == null ? "—" : `$${(micro / 1e6).toFixed(digits)}`);
const n = (v: number) => v.toLocaleString(locale());
/** The same amount in Egyptian pounds, rounded to the pound. */
const egp = (micro: number | null | undefined, rate: number) => (micro == null ? "" : t("EGP {n}", { n: n(Math.round((micro / 1e6) * rate)) }));
const hours = (h: number) => t("{n} h", { n: h < 10 ? h.toFixed(1) : n(Math.round(h)) });
const gb = (g: number) => t("{n} GB", { n: g < 1 ? g.toFixed(2) : g.toFixed(1) });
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
          {data.visitsSource === "served" && <Notice>{t("Guest analytics is off, so visits are the menus Cloudflare served. A guest who reloads counts again, so this runs a little high.")}</Notice>}
          {data.visitsSource === "none" && (
            <Notice kind="warning">
              {data.sources.cloudflare
                ? t("Cloudflare couldn't be read ({error}), so menu visits aren't counted for this period. Fixed plans are split evenly.", { error: data.servedError ?? "" })
                : t("Guest analytics is off and the Cloudflare usage token isn't set, so menu visits aren't counted. Fixed plans are split evenly. Add CF_ACCOUNT_ID and CF_ANALYTICS_TOKEN to the API to count menus served.")}
            </Notice>
          )}
          <div className="kpis">
            <div className="card kpi">
              <p className="kpi-label">{tn(data.days, "Total for {n} day", "Total for {n} days")}</p>
              <p className="kpi-value">{usd(data.total.total)}</p>
              <p className="muted small">{egp(data.total.total, data.egpPerUsd)}</p>
            </div>
            <div className="card kpi">
              <p className="kpi-label">{t("Per 1,000 menu visits")}</p>
              <p className="kpi-value">{usd(data.per1000Visits)}</p>
              <p className="muted small">{tn(data.visits, "{count} visit", "{count} visits", { count: n(data.visits) })}</p>
            </div>
            <div className="card kpi">
              <p className="kpi-label">{t("Database")}</p>
              <p className="kpi-value">{usd(data.database.totalMicroUsd)}</p>
              <p className="muted small">{databaseLine(data.database)}</p>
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
                  <th className="num">{t("Database")}</th>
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
                    <td className="num">{usd(b.cost.database)}</td>
                    <td className="num">{usd(b.cost.fixedShare)}</td>
                    <td className="num">{usd(b.cost.ai)}</td>
                    <td className="num"><strong>{usd(b.cost.total)}</strong></td>
                    <td className="num">{usd(b.per1000Visits)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <DatabasePanel data={data} />
          <UsagePanel units={data.units} />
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

const databaseLine = (d: DatabaseCost) =>
  d.freeComputeUsed != null
    ? t("Free plan: {pct}% of the month's compute", { pct: Math.round(d.freeComputeUsed * 100) })
    : t("{plan} plan: {hours} awake, {gb}", { plan: d.plan, hours: hours(d.awakeHours), gb: gb(d.storageGb) });

/** The database's estimate for the period, and Neon's own figures for its billing period when connected. */
function DatabasePanel({ data }: { data: Costs }) {
  const d = data.database;
  const neon = data.neon;
  return (
    <>
      <h3>{t("Database")}</h3>
      <p className="muted small">{t("Neon bills by the hours the database is awake and the space it uses. It sleeps after 5 minutes without work, so analytics, which writes all day, is what keeps it awake.")}</p>
      <div className="grid-2">
        <div className="card">
          <p className="kpi-label">{t("This period, estimated from activity")}</p>
          <ul className="plain-list">
            <li>{t("Awake about {hours}", { hours: hours(d.awakeHours) })}</li>
            <li>{t("{hours} of compute", { hours: hours(d.computeHours) })}</li>
            <li>{t("Size now {gb}", { gb: gb(d.storageGb) })}</li>
            <li>
              <strong>{usd(d.totalMicroUsd)}</strong> {d.freeComputeUsed != null ? `· ${databaseLine(d)}` : ""}
            </li>
          </ul>
          {d.freeComputeUsed != null && d.freeComputeUsed > 0.8 && <Notice kind="warning">{t("Close to the Free plan's monthly compute. When it runs out the database stops answering until the month resets.")}</Notice>}
        </div>
        <div className="card">
          <p className="kpi-label">{t("Neon's own figures, this billing period")}</p>
          {!neon ? (
            <p className="muted small">{t("Not connected. Add NEON_API_KEY and NEON_PROJECT_ID to the API to show what Neon itself measured.")}</p>
          ) : neon.error ? (
            <Notice kind="warning">{t("Neon couldn't be read: {error}", { error: neon.error })}</Notice>
          ) : (
            <ul className="plain-list">
              <li>{neon.periodStart && neon.periodEnd ? t("{from} to {to}", { from: neon.periodStart.slice(0, 10), to: neon.periodEnd.slice(0, 10) }) : ""}</li>
              <li>{t("Awake {hours}", { hours: hours(neon.activeHours) })}</li>
              <li>{t("{hours} of compute", { hours: hours(neon.computeHours) })}</li>
              <li>{t("Size {gb}", { gb: gb(neon.storageGb) })}</li>
              {neon.bill && (
                <li>
                  <strong>{usd(neon.bill.totalMicroUsd)}</strong> {egp(neon.bill.totalMicroUsd, data.egpPerUsd)}
                </li>
              )}
            </ul>
          )}
        </div>
      </div>
    </>
  );
}

const UNIT_LABELS: Record<string, string> = {
  workerRequests: "Worker requests",
  cpuMs: "CPU milliseconds",
  kvReads: "KV reads",
  kvWrites: "KV writes",
  r2ClassA: "R2 writes",
  r2ClassB: "R2 reads",
  queueOperations: "Queue operations",
  analyticsEngineDataPoints: "Served-menu counts",
  databaseRowsWritten: "Analytics rows stored",
};

/** What the Cloudflare part of the estimate is made of, so it can be checked against the Cloudflare bill. */
function UsagePanel({ units }: { units: Record<string, number> }) {
  const shown = Object.entries(units).filter(([, v]) => v > 0);
  if (!shown.length) return null;
  return (
    <details className="card">
      <summary>{t("Usage behind the estimate")}</summary>
      <table className="table">
        <tbody>
          {shown.map(([k, v]) => (
            <tr key={k}>
              <td>{UNIT_LABELS[k] ? t(UNIT_LABELS[k]!) : k}</td>
              <td className="num">{n(v)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="muted small">{t("Compare with Workers & Pages, KV, R2 and Queues usage in the Cloudflare dashboard. The Workers plan includes 10 million requests, 30 million CPU ms, 10 million KV reads, 10 million R2 reads and 1 million queue operations a month.")}</p>
    </details>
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
                <th className="num">{t("Monthly cost, analytics off")}</th>
                <th className="num">{t("Monthly cost, analytics on")}</th>
                <th className="num">{t("Per 1,000 visits, analytics on")}</th>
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
                  <td className="num">
                    {usd(s.monthCostMicroUsd)}
                    <small className="muted block">{egp(s.monthCostMicroUsd, data.egpPerUsd)}</small>
                  </td>
                  <td className="num">
                    {usd(s.analyticsOn.monthCostMicroUsd)}
                    <small className="muted block">{egp(s.analyticsOn.monthCostMicroUsd, data.egpPerUsd)}</small>
                  </td>
                  <td className="num">{usd(s.analyticsOn.per1000VisitsMicroUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small">{t("With analytics on, every visit writes events, so the database stays awake most of the day; it is costed on Neon's Launch plan with a year of events stored.")}</p>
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
  workerRequests: "Requests to the menu server (page, menu data, live checks)",
  kvReads: "Menu lookups (KV reads)",
  r2ClassB: "Menu file reads (R2)",
  photos: "Dish photos loaded",
  cpuMsPerRequest: "CPU milliseconds per request",
  analyticsRequests: "Analytics requests (when on)",
  eventBatches: "Analytics batches",
  queueOperations: "Queue operations (when on)",
  analyticsRows: "Analytics events stored",
  analyticsEngineDataPoints: "Served-menu counts",
};

const DATABASE_LABELS: Record<string, string> = {
  computeHourMicroUsd: "Price per compute-hour (US$)",
  computeUnits: "Compute size while awake (compute units)",
  suspendMinutes: "Sleeps after (minutes)",
  freeComputeHours: "Free plan compute-hours a month",
  freeStorageGb: "Free plan storage (GB)",
  unseenMinutesPerDay: "Awake minutes a day not seen in activity (backup, reading pages)",
};

/** The fixed plans and the usage per visit behind the estimate. Other prices keep their defaults. */
function PriceEditor() {
  const { data, error, setData } = useLoad(() => get<{ prices: PriceList }>("/platform/ops/prices"), []);
  const save = useAction();
  const [fixed, setFixed] = useState<[string, string][] | null>(null);
  const [perVisit, setPerVisit] = useState<Record<string, string> | null>(null);
  const [database, setDatabase] = useState<Record<string, string> | null>(null);
  const [rate, setRate] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  const rows = fixed ?? Object.entries(data.prices.fixedMonthlyMicroUsd).map(([k, v]) => [k, String(v / 1e6)] as [string, string]);
  const pv = perVisit ?? Object.fromEntries(Object.entries(data.prices.perVisit).map(([k, v]) => [k, String(v)]));
  const db = database ?? Object.fromEntries(Object.entries(data.prices.database).map(([k, v]) => [k, String(k === "computeHourMicroUsd" ? v / 1e6 : v)]));
  const egpRate = rate ?? String(data.prices.egpPerUsd);
  const submit = async () => {
    setSaved(false);
    const body = {
      ...data.prices,
      fixedMonthlyMicroUsd: Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), Math.round(Number(v) * 1e6)])),
      perVisit: Object.fromEntries(Object.entries(pv).map(([k, v]) => [k, Number(v)])),
      database: Object.fromEntries(Object.entries(db).map(([k, v]) => [k, k === "computeHourMicroUsd" ? Math.round(Number(v) * 1e6) : Number(v)])),
      egpPerUsd: Number(egpRate),
    };
    const r = await save.run(() => api<{ prices: PriceList }>("PUT", "/platform/ops/prices", body));
    if (r) {
      setData(r);
      setFixed(null);
      setPerVisit(null);
      setDatabase(null);
      setRate(null);
      setSaved(true);
    }
  };
  return (
    <section className="analytics-section">
      <h2>{t("Price list")}</h2>
      <p className="muted small">{t("Monthly plans and the database are shared between branches by visits. Usage per visit is read from the guest menu code; check the totals against the Cloudflare and Neon bills and adjust.")}</p>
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
        <fieldset>
          <legend>{t("Database (Neon)")}</legend>
          <div className="stack">
            <label>
              {t("Plan")}
              <select value={db.plan} onChange={(e) => setDatabase({ ...db, plan: e.target.value })}>
                <option value="0">{t("Free (no bill, monthly allowance)")}</option>
                <option value="1">{t("Launch (pay for hours awake and storage)")}</option>
              </select>
            </label>
            {Object.entries(db)
              .filter(([k]) => k !== "plan")
              .map(([k, v]) => (
                <label key={k}>
                  {DATABASE_LABELS[k] ? t(DATABASE_LABELS[k]!) : k}
                  <input value={v} inputMode="decimal" onChange={(e) => setDatabase({ ...db, [k]: e.target.value })} />
                </label>
              ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>{t("Currency")}</legend>
          <label>
            {t("Egyptian pounds per US dollar")}
            <input value={egpRate} inputMode="decimal" onChange={(e) => setRate(e.target.value)} />
          </label>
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
