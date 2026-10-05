import { Select } from "../Select";
import { useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { get } from "../api";
import { Loading, Notice, dateTime, useLoad } from "../ui";

/* ----- shapes returned by /api/analytics ----- */

interface PlaceBranch {
  id: string;
  nameEn: string;
  nameAr: string;
}
interface PlaceBrand extends PlaceBranch {
  organizationId: string;
  organizationName: string;
  /** Whether the person can see the brand as a whole, not just some of its branches. */
  wholeBrand: boolean;
  branches: PlaceBranch[];
}
interface Places {
  superAdmin: boolean;
  canExport: boolean;
  brands: PlaceBrand[];
}
interface Labels {
  products: PlaceBranch[];
  categories: PlaceBranch[];
  promotions: PlaceBranch[];
}
/** A headline figure next to the earlier period; no percentage on a small or zero base. */
interface Change {
  current: number;
  previous: number;
  change: number;
  changePct: number | null;
}
interface Summary {
  builtAt: string | null;
  /** When the rollup job last finished. */
  updatedAt: string | null;
  comparison: {
    range: { from: string; to: string };
    endsAt: string | null;
    sessions: Change;
    uniqueBrowsers: Change;
    dishViews: Change;
    engagedSessions: Change;
    searches: Change;
    failedSearches: Change;
    orderListSessions: Change;
  };
  timezone: string;
  sessions: number;
  uniqueBrowsers: { count: number; sessionsWithoutBrowserId: number; note: string };
  dishViews: number;
  dishSeen: number;
  viewRate: number | null;
  quickCloses: number;
  categoryViews: number;
  engagedSessions: number;
  engagedRate: number | null;
  medianEngagedSeconds: number | null;
  searches: { total: number; successful: number; noPick: number; failedNotOnMenu: number; failedNotAvailableNow: number; failedRate: number | null };
  orderListSessions: number;
  excluded: { staffEvents: number; suspectSessions: number; quarantinedEvents: number };
}
interface Day {
  day: string;
  sessions: number;
  dishViews: number;
  engagedSessions: number;
  searches: number;
  failedSearches: number;
  orderListSessions: number;
}
interface BranchRow {
  branchId: string;
  brandId: string;
  sessions: number;
  dishViews: number;
  viewRate: number | null;
  engagedRate: number | null;
  failedSearchRate: number | null;
  orderListSessions: number;
}
interface BrandRow extends Omit<BranchRow, "branchId"> {
  branches: number;
}
interface DishRow {
  productId: string;
  views: number;
  seen: number;
  viewRate: number | null;
  orderListAdds: number;
}
interface SearchRow {
  query: string | null;
  searches: number;
  sessions: number;
  failedNotOnMenu: number;
  failedNotAvailableNow: number;
}
interface PromotionRow {
  promotionId: string;
  exposedSessions: number;
  engagedSessions: number;
  engagementRate: number | null;
  bannerClicks: number;
}

type Insight =
  | { kind: "rising_dish"; productId: string; views: number; previousViews: number; changePct: number }
  | { kind: "zero_result_search"; query: string; failedSearches: number; sessions: number; notOnMenu: number; notAvailableNow: number }
  | { kind: "promotion_engagement"; promotionId: string; exposedSessions: number; engagedSessions: number; engagementRate: number }
  | { kind: "order_list"; sessions: number; visits: number; ratePct: number | null; previousSessions: number; changePct: number | null; topProductId: string | null; topProductAdds: number };
interface Distribution {
  timezone: string;
  byHour: { hour: number; sessions: number }[];
  /** ISO weekday, 1 Monday ... 7 Sunday; `days` is how many of that weekday the range holds. */
  byWeekday: { weekday: number; days: number; sessions: number }[];
  languages: { value: string; sessions: number }[];
  devices: { value: string; sessions: number }[];
}

type Scope = { kind: "platform" } | { kind: "brand"; id: string } | { kind: "branch"; id: string };

/* ----- helpers ----- */

const DAY_MS = 86_400_000;
/** Today in Cairo, where every report day starts and ends. */
const cairoToday = () => new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Cairo" });
const shiftDay = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const shortDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const n = (v: number) => v.toLocaleString("en-GB");
/** "1 visit", "2 visits". */
const visits = (v: number) => `${n(v)} ${v === 1 ? "visit" : "visits"}`;

/** A rate, or the reason there isn't one: rates on fewer than 30 observations are not shown. */
function Rate({ value }: { value: number | null }) {
  return value == null ? <span className="muted" title="Fewer than 30 to measure against">Not enough data</span> : <>{value}%</>;
}
const rateText = (v: number | null) => (v == null ? "not enough data" : String(v));

/** CSV a spreadsheet opens safely: every cell quoted, nothing read as a formula. */
function downloadCsv(name: string, rows: Record<string, unknown>[]) {
  if (!rows.length) return;
  const cell = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
  };
  const head = Object.keys(rows[0]!);
  const text = [head.map(cell).join(","), ...rows.map((r) => head.map((h) => cell(r[h])).join(","))].join("\r\n");
  const url = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Weeks start on Saturday, as restaurant weeks do in Egypt. */
const WEEK_START = 6;
const lastDayOfMonth = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function useRange() {
  const [params, setParams] = useSearchParams();
  const today = cairoToday();
  const preset = params.get("days") ?? (params.get("from") ? "" : "7");
  const to = preset ? today : (params.get("to") ?? today);
  let from = params.get("from") ?? shiftDay(today, -6);
  let compare = "";
  let versus: string;
  if (preset === "week") {
    from = shiftDay(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() - WEEK_START + 7) % 7));
    versus = "last week";
  } else if (preset === "month") {
    // This month so far against the same days of last month.
    const [y, m, d] = today.split("-").map(Number) as [number, number, number];
    const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
    const pad = (v: number) => String(v).padStart(2, "0");
    from = `${y}-${pad(m)}-01`;
    compare = `&cmpFrom=${py}-${pad(pm)}-01&cmpTo=${py}-${pad(pm)}-${pad(Math.min(d, lastDayOfMonth(py, pm)))}`;
    versus = "last month";
  } else {
    if (preset) from = shiftDay(today, -(Number(preset) - 1));
    const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
    versus = `the ${days === 1 ? "day" : `${days} days`} before`;
  }
  const set = (next: Record<string, string>) => setParams(next, { replace: true });
  const query = `from=${from}&to=${to}`;
  return { from, to, preset, set, query, apiQuery: query + compare, versus };
}

/* ----- shared pieces ----- */

/** Said on every analytics page, because the numbers are easy to misread as sales. */
function NotSales() {
  return (
    <Notice>
      These figures show how guests <strong>browse</strong> the menu. They are never orders or sales: a dish view means a
      guest opened the dish, and adding it to the Order list (طلبي) is a reminder on the guest's own phone. Staff phones
      are left out.
    </Notice>
  );
}

function RangePicker({ range }: { range: ReturnType<typeof useRange> }) {
  return (
    <div className="toolbar">
      <div className="segmented" role="group" aria-label="Period">
        {[
          ["week", "This week vs last week"],
          ["month", "This month vs last month"],
        ].map(([d, label]) => (
          <button key={d} className={range.preset === d ? "on" : ""} onClick={() => range.set({ days: d! })}>
            {label}
          </button>
        ))}
      </div>
      <div className="segmented" role="group" aria-label="Last days">
        {["7", "30", "90"].map((d) => (
          <button key={d} className={range.preset === d ? "on" : ""} onClick={() => range.set({ days: d })}>
            {d} days
          </button>
        ))}
      </div>
      <label className="inline-date">
        From
        <input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && range.set({ from: e.target.value, to: range.to })} />
      </label>
      <label className="inline-date">
        To
        <input type="date" value={range.to} min={range.from} max={cairoToday()} onChange={(e) => e.target.value && range.set({ from: range.from, to: e.target.value })} />
      </label>
    </div>
  );
}

/**
 * Change against the earlier period. A percentage only when the earlier figure is big enough to make
 * it honest; otherwise both counts. `of` names what changed when the card itself shows a rate.
 */
function Delta({ c, versus, of }: { c: Change; versus: string; of?: string }) {
  const sign = c.change > 0 ? "+" : c.change < 0 ? "−" : "±";
  const dir = c.change > 0 ? "up" : c.change < 0 ? "down" : "flat";
  const arrow = c.change > 0 ? "▲" : c.change < 0 ? "▼" : "=";
  const what = of ? `${of} ` : "";
  const text =
    c.changePct != null
      ? `${what}${sign}${Math.abs(c.changePct)}% vs ${versus} (${n(c.previous)})`
      : `${of ? `${of}: ` : ""}${n(c.previous)} ${versus} (${sign}${n(Math.abs(c.change))})`;
  return (
    <p className={`kpi-delta ${dir}`} title={c.changePct == null ? "Too few in the earlier period for a fair percentage" : undefined}>
      <span aria-hidden="true">{arrow}</span> {text}
    </p>
  );
}

function Kpi({ label, value, hint, delta }: { label: string; value: ReactNode; hint?: string; delta?: ReactNode }) {
  return (
    <div className="card kpi">
      <p className="kpi-label">{label}</p>
      <p className="kpi-value">{value}</p>
      {delta}
      {hint && <p className="muted small">{hint}</p>}
    </div>
  );
}

function SummaryCards({ s, versus }: { s: Summary; versus: string }) {
  const c = s.comparison;
  return (
    <>
      <div className="kpis">
        <Kpi label="Menu visits" value={n(s.sessions)} delta={<Delta c={c.sessions} versus={versus} />} hint="Times the menu was opened (a visit ends after 30 idle minutes or at midnight)" />
        <Kpi label="Browsers" value={n(s.uniqueBrowsers.count)} delta={<Delta c={c.uniqueBrowsers} versus={versus} />} hint={s.uniqueBrowsers.note} />
        <Kpi label="Visits with interest" value={<Rate value={s.engagedRate} />} delta={<Delta c={c.engagedSessions} versus={versus} of="Visits" />} hint={`${visits(s.engagedSessions)} opened a dish, searched or used the Order list`} />
        <Kpi label="Typical time with the menu" value={s.medianEngagedSeconds == null ? <span className="muted">Not enough data</span> : `${s.medianEngagedSeconds} s`} hint="Median active time per visit" />
        <Kpi label="Dish views" value={n(s.dishViews)} delta={<Delta c={c.dishViews} versus={versus} />} hint={`Opened on purpose; ${n(s.quickCloses)} closed within a second are not counted`} />
        <Kpi label="Opened after seeing" value={<Rate value={s.viewRate} />} hint={`Dish views out of ${n(s.dishSeen)} dishes seen`} />
        <Kpi label="Searches" value={n(s.searches.total)} delta={<Delta c={c.searches} versus={versus} />} hint={`${n(s.searches.successful)} led to a dish`} />
        <Kpi label="Searches that found nothing" value={<Rate value={s.searches.failedRate} />} delta={<Delta c={c.failedSearches} versus={versus} of="Searches" />} hint={`${n(s.searches.failedNotOnMenu)} not on the menu, ${n(s.searches.failedNotAvailableNow)} not available now`} />
        <Kpi label="Visits that used the Order list" value={n(s.orderListSessions)} delta={<Delta c={c.orderListSessions} versus={versus} />} hint="A reminder list on the guest's phone, not an order" />
      </div>
      <p className="muted small">
        Days run midnight to midnight, Cairo time. Compared with {shortDay(c.range.from)}
        {c.range.to !== c.range.from && ` to ${shortDay(c.range.to)}`}
        {c.endsAt && ` up to ${new Date(c.endsAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Cairo" })}, the same time as now`}
        . Percentages are left out when the earlier figure is under 30. Left out of the figures: {n(s.excluded.staffEvents)} staff events,{" "}
        {n(s.excluded.suspectSessions)} automated-looking visits, {n(s.excluded.quarantinedEvents)} unreadable events.
      </p>
    </>
  );
}

/** Figures are rebuilt every few minutes; say when they last were. */
function Freshness({ s }: { s: Summary }) {
  const at = s.updatedAt ?? s.builtAt;
  return <p className="muted small freshness">{at ? `Figures updated at ${dateTime(at)}` : "No figures yet."}</p>;
}

/** Rule-based observations, each with the counts behind it. Never a claim about orders or sales. */
function Insights({ items, name, versus }: { items: Insight[]; name: (id: string) => string; versus: string }) {
  const line = (i: Insight): ReactNode => {
    switch (i.kind) {
      case "rising_dish":
        return (
          <>
            <strong>More interest in {name(i.productId) || "a removed dish"}</strong>: {n(i.views)} dish views, up {i.changePct}% from {n(i.previousViews)} {versus}.{" "}
            <span className="muted">Based on {n(i.views + i.previousViews)} views.</span>
          </>
        );
      case "zero_result_search":
        return (
          <>
            <strong>Guests looked for “{i.query}”</strong> and found nothing {n(i.failedSearches)} {i.failedSearches === 1 ? "time" : "times"} ({visits(i.sessions)}
            {i.notAvailableNow ? `; ${n(i.notAvailableNow)} were for something not available at that time` : "; it is not on the menu"}).
          </>
        );
      case "promotion_engagement":
        return (
          <>
            <strong>{name(i.promotionId) || "A removed promotion"}</strong> drew interest in {i.engagementRate}% of the visits that saw it ({n(i.engagedSessions)} of{" "}
            {n(i.exposedSessions)}): a banner tap, or opening or saving a dish on offer.
          </>
        );
      case "order_list":
        return (
          <>
            <strong>{visits(i.sessions)} added dishes to the Order list</strong>
            {i.ratePct != null && ` (${i.ratePct}% of ${visits(i.visits)})`}
            {i.changePct != null ? `, ${i.changePct >= 0 ? "up" : "down"} ${Math.abs(i.changePct)}% from ${n(i.previousSessions)} ${versus}` : `; ${n(i.previousSessions)} ${versus}`}.
            {i.topProductId && ` Added most: ${name(i.topProductId) || "a removed dish"} (${visits(i.topProductAdds)}).`}{" "}
            <span className="muted">A reminder on the guest's phone, not an order.</span>
          </>
        );
    }
  };
  return (
    <section className="card insights" aria-labelledby="insights-title">
      <h2 id="insights-title">Insights</h2>
      {items.length === 0 ? (
        <p className="muted">Nothing stands out yet. Trends need at least 100 views of a dish in both periods.</p>
      ) : (
        <ul>
          {items.map((i, k) => (
            <li key={k} className={`insight insight-${i.kind}`}>
              {line(i)}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const LANGUAGES: Record<string, string> = { ar: "Arabic", en: "English", unknown: "Not known" };
const DEVICES: Record<string, string> = { phone: "Phone", tablet: "Tablet", desktop: "Computer", unknown: "Not known" };

/** Small vertical bars with a label under each, drawn inline like the trend chart. */
function Bars({ rows, label }: { rows: { key: string; label: string; value: number; title: string }[]; label: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const bw = 30;
  const w = bw * rows.length;
  const h = 120;
  const every = rows.length > 12 ? 2 : 1;
  return (
    <svg className="trend" viewBox={`0 0 ${w} ${h + 22}`} role="img" aria-label={label}>
      <line x1="0" x2={w} y1={h} y2={h} className="trend-axis" />
      {rows.map((r, i) => {
        const bh = (r.value / max) * (h - 14);
        return (
          <g key={r.key}>
            <rect x={i * bw + 2} y={h - bh} width={Math.max(bw - 4, 1)} height={bh} className="trend-bar">
              <title>{r.title}</title>
            </rect>
            {i % every === 0 && (
              <text x={i * bw + bw / 2} y={h + 16} textAnchor="middle" className="trend-label">
                {r.label}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** Share of visits per value, as a list with a thin bar. */
function Shares({ rows, names }: { rows: { value: string; sessions: number }[]; names: Record<string, string> }) {
  const total = rows.reduce((a, r) => a + r.sessions, 0);
  if (!total) return <Empty />;
  return (
    <ul className="shares">
      {rows.map((r) => {
        const pct = Math.round((r.sessions / total) * 100);
        return (
          <li key={r.value}>
            <span>{names[r.value] ?? r.value.toUpperCase()}</span>
            <span className="share-bar" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </span>
            <span className="num">
              {n(r.sessions)} <span className="muted">· {total >= 30 ? `${pct}%` : "few visits"}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function When({ d }: { d: Distribution }) {
  const tz = d.timezone === "Africa/Cairo" ? "Cairo time" : d.timezone;
  return (
    <Section title="When and how guests visit" hint={`Times are ${tz} (${d.timezone}), by the hour each visit started.`}>
      <div className="dist-grid">
        <div className="card dist-wide">
          <h3>By hour of day</h3>
          <Bars
            label={`Visits by hour of day, ${tz}`}
            rows={d.byHour.map((h) => ({ key: String(h.hour), label: String(h.hour).padStart(2, "0"), value: h.sessions, title: `${String(h.hour).padStart(2, "0")}:00–${String(h.hour).padStart(2, "0")}:59: ${visits(h.sessions)}` }))}
          />
        </div>
        <div className="card">
          <h3>By day of the week</h3>
          <p className="muted small">Average visits per day, so a weekday that occurs more often in the period isn't favoured.</p>
          <Bars
            label="Average visits per weekday"
            rows={[6, 7, 1, 2, 3, 4, 5].map((wd) => {
              const r = d.byWeekday.find((x) => x.weekday === wd)!;
              const avg = r.days ? Math.round(r.sessions / r.days) : 0;
              return { key: String(wd), label: WEEKDAYS[wd - 1]!, value: avg, title: `${WEEKDAYS[wd - 1]}: ${visits(avg)} a day on average (${visits(r.sessions)} over ${r.days} days)` };
            })}
          />
        </div>
        <div className="card">
          <h3>Menu language</h3>
          <p className="muted small">The language the menu opened in.</p>
          <Shares rows={d.languages} names={LANGUAGES} />
        </div>
        <div className="card">
          <h3>Device</h3>
          <Shares rows={d.devices} names={DEVICES} />
        </div>
      </div>
    </Section>
  );
}

const TREND_METRICS: { key: keyof Omit<Day, "day">; label: string }[] = [
  { key: "sessions", label: "Menu visits" },
  { key: "dishViews", label: "Dish views" },
  { key: "engagedSessions", label: "Visits with interest" },
  { key: "searches", label: "Searches" },
  { key: "failedSearches", label: "Searches that found nothing" },
  { key: "orderListSessions", label: "Order list visits" },
];

/** Daily bars for one figure, drawn inline (no chart library). */
function Trend({ days }: { days: Day[] }) {
  const [metric, setMetric] = useState<(typeof TREND_METRICS)[number]["key"]>("sessions");
  const label = TREND_METRICS.find((m) => m.key === metric)!.label;
  const values = days.map((d) => d[metric]);
  const max = Math.max(1, ...values);
  const w = 720;
  const h = 160;
  const gap = days.length > 60 ? 0 : 2;
  const bw = w / Math.max(days.length, 1);
  const every = Math.ceil(days.length / 8);
  return (
    <section className="card">
      <div className="page-head">
        <h2>Day by day</h2>
        <Select value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)} aria-label="Figure to chart">
          {TREND_METRICS.map((m) => (
            <option key={m.key} value={m.key}>
              {m.label}
            </option>
          ))}
        </Select>
      </div>
      <svg className="trend" viewBox={`0 0 ${w} ${h + 22}`} role="img" aria-label={`${label} per day, highest ${max}`}>
        <line x1="0" x2={w} y1={h} y2={h} className="trend-axis" />
        {days.map((d, i) => {
          const bh = (d[metric] / max) * (h - 14);
          return (
            <g key={d.day}>
              <rect x={i * bw + gap / 2} y={h - bh} width={Math.max(bw - gap, 1)} height={bh} className="trend-bar">
                <title>{`${shortDay(d.day)}: ${n(d[metric])}`}</title>
              </rect>
              {i % every === 0 && (
                <text x={i * bw + bw / 2} y={h + 16} textAnchor="middle" className="trend-label">
                  {shortDay(d.day)}
                </text>
              )}
            </g>
          );
        })}
        <text x="2" y="10" className="trend-label">
          {n(max)}
        </text>
      </svg>
    </section>
  );
}

function Section({ title, hint, onCsv, children }: { title: string; hint?: string; onCsv?: () => void; children: ReactNode }) {
  return (
    <section className="analytics-section">
      <div className="page-head">
        <div>
          <h2>{title}</h2>
          {hint && <p className="muted small">{hint}</p>}
        </div>
        {onCsv && (
          <button className="ghost" onClick={onCsv}>
            Download CSV
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

const Empty = () => <p className="muted">Nothing recorded in this period.</p>;

/** Long lists start short; the whole list is one tap away (and always in the CSV). */
const SHORT_LIST = 10;
function useShowAll() {
  const [all, setAll] = useState<Record<string, boolean>>({});
  return {
    take: <T,>(key: string, rows: T[]) => (all[key] ? rows : rows.slice(0, SHORT_LIST)),
    more: (key: string, total: number) =>
      total > SHORT_LIST && (
        <button className="ghost" onClick={() => setAll((a) => ({ ...a, [key]: !a[key] }))}>
          {all[key] ? "Show fewer" : `Show all ${total}`}
        </button>
      ),
  };
}

/* ----- one view: platform, brand or branch ----- */

function AnalyticsView({ scope, places, base }: { scope: Scope; places: Places; base: string }) {
  const range = useRange();
  const path = scope.kind === "platform" ? "/platform" : `/${scope.kind === "brand" ? "brands" : "branches"}/${scope.id}`;
  const brandOf = (branchId: string) => places.brands.find((b) => b.branches.some((x) => x.id === branchId));
  const brand = scope.kind === "brand" ? places.brands.find((b) => b.id === scope.id) : scope.kind === "branch" ? brandOf(scope.id) : undefined;
  const branch = scope.kind === "branch" ? brand?.branches.find((x) => x.id === scope.id) : undefined;
  const title = scope.kind === "platform" ? "All restaurants" : scope.kind === "brand" ? (brand?.nameEn ?? "Brand") : `${branch?.nameEn ?? "Branch"} · ${brand?.nameEn ?? ""}`;
  const slug = (scope.kind === "platform" ? "all-restaurants" : title).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const csv = places.canExport ? (what: string, rows: Record<string, unknown>[]) => () => downloadCsv(`${slug}-${what}-${range.from}-to-${range.to}`, rows) : undefined;

  const { data, error } = useLoad(async () => {
    const q = (view: string) => get<unknown>(`/analytics${path}/${view}?${range.apiQuery}`);
    const [summary, insights, distribution, daily, dishes, searches] = await Promise.all([q("summary"), q("insights"), q("distribution"), q("daily"), q("dishes"), q("searches")]);
    const extra =
      scope.kind === "platform"
        ? { brands: await q("brands"), branches: await q("branches") }
        : scope.kind === "brand"
          ? { branches: await q("branches"), categories: await q("categories"), promotions: await q("promotions") }
          : { categories: await q("categories"), promotions: await q("promotions") };
    // Dish and section names: one brand's catalog, or every brand's for the platform view.
    const brandIds = scope.kind === "platform" ? places.brands.map((b) => b.id) : brand ? [brand.id] : [];
    const labels = await Promise.all(brandIds.map((id) => get<Labels>(`/analytics/labels?brandId=${id}`)));
    return {
      summary: summary as Summary,
      insights: (insights as { items: Insight[] }).items,
      distribution: distribution as Distribution,
      daily: daily as Day[],
      dishes: dishes as DishRow[],
      searches: searches as { queries: SearchRow[]; other: SearchRow },
      brands: (extra as { brands?: BrandRow[] }).brands,
      branches: (extra as { branches?: BranchRow[] }).branches,
      categories: (extra as { categories?: { categoryId: string; views: number }[] }).categories,
      promotions: (extra as { promotions?: PromotionRow[] }).promotions,
      names: new Map(labels.flatMap((l) => [...l.products, ...l.categories, ...l.promotions]).map((x) => [x.id, x])),
    };
  }, [path, range.apiQuery]);

  const list = useShowAll();
  const name = (id: string) => data?.names.get(id)?.nameEn || <span className="muted">Removed dish or section</span>;
  const nameText = (id: string) => data?.names.get(id)?.nameEn ?? "";
  const branchName = (id: string) => brandOf(id)?.branches.find((x) => x.id === id)?.nameEn ?? id;
  const brandName = (id: string) => places.brands.find((b) => b.id === id)?.nameEn ?? id;

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted small crumbs">
            {places.superAdmin && scope.kind !== "platform" && <Link to={`${base}?${range.query}`}>All restaurants</Link>}
            {places.superAdmin && scope.kind !== "platform" && " / "}
            {scope.kind === "branch" && brand?.wholeBrand && <Link to={`${base}/brands/${brand.id}?${range.query}`}>{brand.nameEn}</Link>}
          </p>
          <h1>{title}</h1>
          {scope.kind !== "platform" && brand && places.superAdmin && <p className="muted">{brand.organizationName}</p>}
        </div>
        <PlacePicker places={places} base={base} scope={scope} query={range.query} />
      </div>
      <NotSales />
      <RangePicker range={range} />
      {error && <Notice kind="error">{error}</Notice>}
      {!data ? (
        <Loading what="figures" />
      ) : (
        <>
          <Freshness s={data.summary} />
          <Insights items={data.insights} name={nameText} versus={range.versus} />
          <SummaryCards s={data.summary} versus={range.versus} />
          <Trend days={data.daily} />
          <When d={data.distribution} />

          {data.brands && (
            <Section title="Brands, ranked by visits" hint="Rates are per visit, so a busy brand doesn't rank first just for being busy." onCsv={csv?.("brands", data.brands.map((b) => ({ brand: brandName(b.brandId), branches: b.branches, visits: b.sessions, dishViews: b.dishViews, openedAfterSeeingPct: rateText(b.viewRate), visitsWithInterestPct: rateText(b.engagedRate), searchesFoundNothingPct: rateText(b.failedSearchRate), orderListVisits: b.orderListSessions })))}>
              {data.brands.length === 0 ? <Empty /> : (
                <table className="table card">
                  <thead>
                    <tr>
                      <th>Brand</th>
                      <th className="num">Branches</th>
                      <th className="num">Visits</th>
                      <th className="num">Dish views</th>
                      <th className="num">Opened after seeing</th>
                      <th className="num">Visits with interest</th>
                      <th className="num">Searches that found nothing</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.brands.map((b) => (
                      <tr key={b.brandId}>
                        <td>
                          <Link to={`${base}/brands/${b.brandId}?${range.query}`}>{brandName(b.brandId)}</Link>
                        </td>
                        <td className="num">{b.branches}</td>
                        <td className="num">{n(b.sessions)}</td>
                        <td className="num">{n(b.dishViews)}</td>
                        <td className="num"><Rate value={b.viewRate} /></td>
                        <td className="num"><Rate value={b.engagedRate} /></td>
                        <td className="num"><Rate value={b.failedSearchRate} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>
          )}

          {data.branches && (
            <Section title={scope.kind === "platform" ? "Branches, ranked by visits" : "Branches side by side"} hint="Rates are per visit, so a busy branch doesn't look better just for being busy." onCsv={csv?.("branches", data.branches.map((b) => ({ branch: branchName(b.branchId), brand: brandName(b.brandId), visits: b.sessions, dishViews: b.dishViews, openedAfterSeeingPct: rateText(b.viewRate), visitsWithInterestPct: rateText(b.engagedRate), searchesFoundNothingPct: rateText(b.failedSearchRate), orderListVisits: b.orderListSessions })))}>
              {data.branches.length === 0 ? <Empty /> : (
                <table className="table card">
                  <thead>
                    <tr>
                      <th>Branch</th>
                      {scope.kind === "platform" && <th>Brand</th>}
                      <th className="num">Visits</th>
                      <th className="num">Dish views</th>
                      <th className="num">Opened after seeing</th>
                      <th className="num">Visits with interest</th>
                      <th className="num">Searches that found nothing</th>
                      <th className="num">Order list visits</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.branches.map((b) => (
                      <tr key={b.branchId}>
                        <td>
                          <Link to={`${base}/branches/${b.branchId}?${range.query}`}>{branchName(b.branchId)}</Link>
                        </td>
                        {scope.kind === "platform" && <td>{brandName(b.brandId)}</td>}
                        <td className="num">{n(b.sessions)}</td>
                        <td className="num">{n(b.dishViews)}</td>
                        <td className="num"><Rate value={b.viewRate} /></td>
                        <td className="num"><Rate value={b.engagedRate} /></td>
                        <td className="num"><Rate value={b.failedSearchRate} /></td>
                        <td className="num">{n(b.orderListSessions)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>
          )}

          <Section title="Most viewed dishes" hint="A view counts once per visit. 'Seen' means the dish was on screen for at least 2 seconds." onCsv={csv?.("dishes", data.dishes.map((d) => ({ dish: nameText(d.productId), views: d.views, seen: d.seen, openedAfterSeeingPct: rateText(d.viewRate), addedToOrderList: d.orderListAdds })))}>
            {data.dishes.length === 0 ? <Empty /> : (
              <table className="table card">
                <thead>
                  <tr>
                    <th>Dish</th>
                    <th className="num">Views</th>
                    <th className="num">Seen</th>
                    <th className="num">Opened after seeing</th>
                    <th className="num">Added to Order list</th>
                  </tr>
                </thead>
                <tbody>
                  {list.take("dishes", data.dishes).map((d) => (
                    <tr key={d.productId}>
                      <td>{name(d.productId)}</td>
                      <td className="num">{n(d.views)}</td>
                      <td className="num">{n(d.seen)}</td>
                      <td className="num"><Rate value={d.viewRate} /></td>
                      <td className="num">{n(d.orderListAdds)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {list.more("dishes", data.dishes.length)}
          </Section>

          {data.categories && (
            <Section title="Sections read" hint="A section counts once per visit when a guest stayed on it for 3 seconds." onCsv={csv?.("sections", data.categories.map((c) => ({ section: nameText(c.categoryId), visits: c.views })))}>
              {data.categories.length === 0 ? <Empty /> : (
                <table className="table card">
                  <thead>
                    <tr>
                      <th>Section</th>
                      <th className="num">Visits that read it</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.take("sections", data.categories).map((c) => (
                      <tr key={c.categoryId}>
                        <td>{name(c.categoryId)}</td>
                        <td className="num">{n(c.views)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {list.more("sections", data.categories!.length)}
            </Section>
          )}

          <Section title="What guests searched for" hint="The words a guest settled on. Words searched in only one visit are grouped under 'Other searches' to protect privacy." onCsv={csv?.("searches", [...data.searches.queries, { ...data.searches.other, query: "Other searches" }].map((q) => ({ search: q.query, searches: q.searches, visits: q.sessions, notOnMenu: q.failedNotOnMenu, notAvailableNow: q.failedNotAvailableNow })))}>
            {data.searches.queries.length === 0 && data.searches.other.searches === 0 ? <Empty /> : (
              <table className="table card">
                <thead>
                  <tr>
                    <th>Search</th>
                    <th className="num">Searches</th>
                    <th className="num">Visits</th>
                    <th className="num">Found nothing: not on the menu</th>
                    <th className="num">Found nothing: not available now</th>
                  </tr>
                </thead>
                <tbody>
                  {[...list.take("searches", data.searches.queries), ...(data.searches.other.searches ? [data.searches.other] : [])].map((q) => (
                    <tr key={q.query ?? "other"}>
                      <td>{q.query ?? <em className="muted">Other searches</em>}</td>
                      <td className="num">{n(q.searches)}</td>
                      <td className="num">{n(q.sessions)}</td>
                      <td className="num">{n(q.failedNotOnMenu)}</td>
                      <td className="num">{n(q.failedNotAvailableNow)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {list.more("searches", data.searches.queries.length)}
          </Section>

          {data.promotions && (
            <Section title="Promotions" hint="Engaged = tapped the banner, or opened or saved a dish while it was on offer. Not a measure of sales." onCsv={csv?.("promotions", data.promotions.map((p) => ({ promotion: nameText(p.promotionId) || p.promotionId, visitsThatSawIt: p.exposedSessions, engagedVisits: p.engagedSessions, engagedPct: rateText(p.engagementRate), bannerTaps: p.bannerClicks })))}>
              {data.promotions.length === 0 ? <Empty /> : (
                <table className="table card">
                  <thead>
                    <tr>
                      <th>Promotion</th>
                      <th className="num">Visits that saw it</th>
                      <th className="num">Engaged visits</th>
                      <th className="num">Engaged</th>
                      <th className="num">Banner taps</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.promotions.map((p) => (
                      <tr key={p.promotionId}>
                        <td>{data.names.get(p.promotionId)?.nameEn ?? <span className="muted">Removed promotion</span>}</td>
                        <td className="num">{n(p.exposedSessions)}</td>
                        <td className="num">{n(p.engagedSessions)}</td>
                        <td className="num"><Rate value={p.engagementRate} /></td>
                        <td className="num">{n(p.bannerClicks)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Section>
          )}
        </>
      )}
    </>
  );
}

/** Jump to any brand or branch the person can see. */
function PlacePicker({ places, base, scope, query }: { places: Places; base: string; scope: Scope; query: string }) {
  const navigate = useNavigate();
  const current = scope.kind === "platform" ? "" : `${scope.kind}:${scope.id}`;
  const go = (v: string) => {
    const [kind, id] = v.split(":");
    navigate(v ? `${base}/${kind === "brand" ? "brands" : "branches"}/${id}?${query}` : `${base}?${query}`);
  };
  return (
    <Select value={current} onChange={(e) => go(e.target.value)} aria-label="Brand or branch">
      {places.superAdmin && <option value="">All restaurants</option>}
      {places.brands.map((b) => (
        <optgroup key={b.id} label={places.superAdmin ? `${b.nameEn} · ${b.organizationName}` : b.nameEn}>
          {b.wholeBrand && <option value={`brand:${b.id}`}>{b.nameEn} (whole brand)</option>}
          {b.branches.map((x) => (
            <option key={x.id} value={`branch:${x.id}`}>
              {x.nameEn}
            </option>
          ))}
        </optgroup>
      ))}
    </Select>
  );
}

/* ----- routes ----- */

function usePlaces() {
  return useLoad(() => get<Places>("/analytics/places"), []);
}

function WithPlaces({ children }: { children: (places: Places) => ReactNode }) {
  const { data, error } = usePlaces();
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!data) return <Loading />;
  if (!data.superAdmin && data.brands.length === 0) return <Notice>You don't have access to analytics for any brand or branch. Ask an Owner if you need it.</Notice>;
  return <>{children(data)}</>;
}

/** Restaurant /analytics: the first brand the person sees as a whole, otherwise their first branch. */
export function AnalyticsHome() {
  const [params] = useSearchParams();
  return (
    <WithPlaces>
      {(places) => {
        const whole = places.brands.find((b) => b.wholeBrand);
        const target = whole ? `/analytics/brands/${whole.id}` : `/analytics/branches/${places.brands[0]!.branches[0]!.id}`;
        return <Navigate to={`${target}?${params}`} replace />;
      }}
    </WithPlaces>
  );
}

/** Brand or branch analytics, under the restaurant dashboard or the platform console. */
export function PlaceAnalytics({ base }: { base: string }) {
  const { brandId, branchId } = useParams();
  const scope: Scope = branchId ? { kind: "branch", id: branchId } : { kind: "brand", id: brandId! };
  return <WithPlaces>{(places) => <AnalyticsView key={`${scope.kind}:${scope.id}`} scope={scope} places={places} base={base} />}</WithPlaces>;
}

/** Super admin: every restaurant, with rankings and drill-down. */
export function PlatformAnalytics() {
  return (
    <WithPlaces>
      {(places) => (places.superAdmin ? <AnalyticsView scope={{ kind: "platform" }} places={places} base="/console/analytics" /> : <Notice>Only a super admin can see every restaurant.</Notice>)}
    </WithPlaces>
  );
}
