import { Select } from "../Select";
import { useState, type ReactNode } from "react";
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router";
import { api, get } from "../api";
import { Loading, Notice, dateTime, useLoad } from "../ui";
import { locale, nm, t, tn, tr, tx } from "../i18n";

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
const shortDay = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString(locale(), { day: "numeric", month: "short", timeZone: "UTC" });
const n = (v: number) => v.toLocaleString(locale());
/** "1 visit", "2 visits". */
const visits = (v: number) => tn(v, "{count} visit", "{count} visits", { count: n(v) });

/** A rate, or the reason there isn't one: rates on fewer than 30 observations are not shown. */
function Rate({ value }: { value: number | null }) {
  return value == null ? <span className="muted" title={t("Fewer than 30 to measure against")}>{t("Not enough data")}</span> : <>{value}%</>;
}
const rateText = (v: number | null) => (v == null ? t("not enough data") : String(v));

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
    versus = t("last week");
  } else if (preset === "month") {
    // This month so far against the same days of last month.
    const [y, m, d] = today.split("-").map(Number) as [number, number, number];
    const [py, pm] = m === 1 ? [y - 1, 12] : [y, m - 1];
    const pad = (v: number) => String(v).padStart(2, "0");
    from = `${y}-${pad(m)}-01`;
    compare = `&cmpFrom=${py}-${pad(pm)}-01&cmpTo=${py}-${pad(pm)}-${pad(Math.min(d, lastDayOfMonth(py, pm)))}`;
    versus = t("last month");
  } else {
    if (preset) from = shiftDay(today, -(Number(preset) - 1));
    const days = Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS) + 1;
    versus = tn(days, "the day before", "the {n} days before");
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
      {tx(
        "These figures show how guests {browse} the menu. They are never orders or sales: a dish view means a guest opened the dish, and adding it to the Order list (طلبي) is a reminder on the guest's own phone. Staff phones are left out.",
        { browse: <strong>{t("browse")}</strong> },
      )}
    </Notice>
  );
}

function RangePicker({ range }: { range: ReturnType<typeof useRange> }) {
  return (
    <div className="toolbar">
      <div className="segmented" role="group" aria-label={t("Period")}>
        {[
          ["week", t("This week vs last week")],
          ["month", t("This month vs last month")],
        ].map(([d, label]) => (
          <button key={d} className={range.preset === d ? "on" : ""} onClick={() => range.set({ days: d! })}>
            {label}
          </button>
        ))}
      </div>
      <div className="segmented" role="group" aria-label={t("Last days")}>
        {["7", "30", "90"].map((d) => (
          <button key={d} className={range.preset === d ? "on" : ""} onClick={() => range.set({ days: d })}>
            {tn(Number(d), "{n} day", "{n} days")}
          </button>
        ))}
      </div>
      <label className="inline-date">
        {t("From")}
        <input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && range.set({ from: e.target.value, to: range.to })} />
      </label>
      <label className="inline-date">
        {t("To")}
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
  const vars = { of: of ?? "", versus, previous: n(c.previous) };
  const text =
    c.changePct != null
      ? of
        ? t("{of} {change}% vs {versus} ({previous})", { ...vars, change: `${sign}${Math.abs(c.changePct)}` })
        : t("{change}% vs {versus} ({previous})", { ...vars, change: `${sign}${Math.abs(c.changePct)}` })
      : of
        ? t("{of}: {previous} {versus} ({change})", { ...vars, change: `${sign}${n(Math.abs(c.change))}` })
        : t("{previous} {versus} ({change})", { ...vars, change: `${sign}${n(Math.abs(c.change))}` });
  return (
    <p className={`kpi-delta ${dir}`} title={c.changePct == null ? t("Too few in the earlier period for a fair percentage") : undefined}>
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

interface OrderListUse {
  sessions: number;
  addSessions: number;
  addRate: number | null;
  openSessions: number;
  openRate: number | null;
  addThenOpenSessions: number;
  checkedRate: number | null;
  removeSessions: number;
  dishesAdded: number;
  dishesPerAddingVisit: number | null;
}

/** Whether guests use the Order list (طلبي) at all, in visits. Never shown as orders. */
function OrderListSection({ o, onCsv }: { o: OrderListUse; onCsv?: () => void }) {
  return (
    <Section title={t("Order list use")} hint={t("How many visits use the Order list (طلبي). It is a reminder on the guest's own phone and nothing reaches the restaurant, so these are not orders.")} onCsv={onCsv}>
      {o.sessions === 0 ? <Empty /> : (
        <div className="kpis">
          <Kpi label={t("Added a dish")} value={<Rate value={o.addRate} />} hint={t("{visits} out of {total}", { visits: visits(o.addSessions), total: n(o.sessions) })} />
          <Kpi label={t("Opened the Order list")} value={<Rate value={o.openRate} />} hint={t("{visits} tapped the Order button", { visits: visits(o.openSessions) })} />
          <Kpi label={t("Checked the list after adding")} value={<Rate value={o.checkedRate} />} hint={t("{visits} of the visits that added a dish then opened the list", { visits: visits(o.addThenOpenSessions) })} />
          <Kpi label={t("Dishes per list")} value={o.dishesPerAddingVisit == null ? <span className="muted">{t("Not enough data")}</span> : n(o.dishesPerAddingVisit)} hint={t("{count} dishes added in all, counting quantities", { count: n(o.dishesAdded) })} />
          <Kpi label={t("Took a dish off")} value={n(o.removeSessions)} hint={t("Visits that removed a dish or cleared the list")} />
        </div>
      )}
    </Section>
  );
}

function SummaryCards({ s, versus }: { s: Summary; versus: string }) {
  const c = s.comparison;
  const period = c.range.to !== c.range.from ? t("{from} to {to}", { from: shortDay(c.range.from), to: shortDay(c.range.to) }) : shortDay(c.range.from);
  return (
    <>
      <div className="kpis">
        <Kpi label={t("Menu visits")} value={n(s.sessions)} delta={<Delta c={c.sessions} versus={versus} />} hint={t("Times the menu was opened (a visit ends after 30 idle minutes or at midnight)")} />
        <Kpi label={t("Browsers")} value={n(s.uniqueBrowsers.count)} delta={<Delta c={c.uniqueBrowsers} versus={versus} />} hint={tr(s.uniqueBrowsers.note)} />
        <Kpi label={t("Visits with interest")} value={<Rate value={s.engagedRate} />} delta={<Delta c={c.engagedSessions} versus={versus} of={t("Visits")} />} hint={t("{visits} opened a dish, searched or used the Order list", { visits: visits(s.engagedSessions) })} />
        <Kpi label={t("Typical time with the menu")} value={s.medianEngagedSeconds == null ? <span className="muted">{t("Not enough data")}</span> : t("{n} s", { n: s.medianEngagedSeconds })} hint={t("Median active time per visit")} />
        <Kpi label={t("Dish views")} value={n(s.dishViews)} delta={<Delta c={c.dishViews} versus={versus} />} hint={t("Opened on purpose; {count} closed within a second are not counted", { count: n(s.quickCloses) })} />
        <Kpi label={t("Opened after seeing")} value={<Rate value={s.viewRate} />} hint={t("Dish views out of {count} dishes seen", { count: n(s.dishSeen) })} />
        <Kpi label={t("Searches")} value={n(s.searches.total)} delta={<Delta c={c.searches} versus={versus} />} hint={t("{count} led to a dish", { count: n(s.searches.successful) })} />
        <Kpi label={t("Searches that found nothing")} value={<Rate value={s.searches.failedRate} />} delta={<Delta c={c.failedSearches} versus={versus} of={t("Searches")} />} hint={t("{notOnMenu} not on the menu, {notNow} not available now", { notOnMenu: n(s.searches.failedNotOnMenu), notNow: n(s.searches.failedNotAvailableNow) })} />
        <Kpi label={t("Visits that used the Order list")} value={n(s.orderListSessions)} delta={<Delta c={c.orderListSessions} versus={versus} />} hint={t("A reminder list on the guest's phone, not an order")} />
      </div>
      <p className="muted small">
        {t("Days run midnight to midnight, Cairo time.")}{" "}
        {c.endsAt
          ? t("Compared with {period} up to {time}, the same time as now.", { period, time: new Date(c.endsAt).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Cairo" }) })
          : t("Compared with {period}.", { period })}{" "}
        {t("Percentages are left out when the earlier figure is under 30.")}{" "}
        {t("Left out of the figures: {staff} staff events, {suspect} automated-looking visits, {unreadable} unreadable events.", {
          staff: n(s.excluded.staffEvents),
          suspect: n(s.excluded.suspectSessions),
          unreadable: n(s.excluded.quarantinedEvents),
        })}
      </p>
    </>
  );
}

/** Today's figures are rebuilt when the page opens (at most every 2 minutes) and every hour; say when they last were. */
function Freshness({ s }: { s: Summary }) {
  const at = s.updatedAt ?? s.builtAt;
  return <p className="muted small freshness">{at ? t("Figures updated at {time}", { time: dateTime(at) }) : t("No figures yet.")}</p>;
}

/** Rule-based observations, each with the counts behind it. Never a claim about orders or sales. */
function Insights({ items, name, versus }: { items: Insight[]; name: (id: string) => string; versus: string }) {
  const line = (i: Insight): ReactNode => {
    switch (i.kind) {
      case "rising_dish":
        return (
          <>
            {tx("{headline}: {views} dish views, up {pct}% from {previous} {versus}.", {
              headline: <strong>{t("More interest in {dish}", { dish: name(i.productId) || t("a removed dish") })}</strong>,
              views: n(i.views),
              pct: i.changePct,
              previous: n(i.previousViews),
              versus,
            })}{" "}
            <span className="muted">{t("Based on {count} views.", { count: n(i.views + i.previousViews) })}</span>
          </>
        );
      case "zero_result_search":
        return (
          <>
            {(() => {
              const parts = {
                headline: <strong>{t("Guests looked for “{query}”", { query: i.query })}</strong>,
                times: tn(i.failedSearches, "{count} time", "{count} times", { count: n(i.failedSearches) }),
                visits: visits(i.sessions),
                count: n(i.notAvailableNow),
              };
              return i.notAvailableNow
                ? tx("{headline} and found nothing {times} ({visits}; {count} were for something not available at that time).", parts)
                : tx("{headline} and found nothing {times} ({visits}; it is not on the menu).", parts);
            })()}
          </>
        );
      case "promotion_engagement":
        return (
          <>
            {tx("{promotion} drew interest in {pct}% of the visits that saw it ({engaged} of {exposed}): a banner tap, or opening or saving a dish on offer.", {
              promotion: <strong>{name(i.promotionId) || t("A removed promotion")}</strong>,
              pct: i.engagementRate,
              engaged: n(i.engagedSessions),
              exposed: n(i.exposedSessions),
            })}
          </>
        );
      case "order_list": {
        const headline = <strong>{t("{visits} added dishes to the Order list", { visits: visits(i.sessions) })}</strong>;
        const start = i.ratePct != null ? tx("{headline} ({pct}% of {total})", { headline, pct: i.ratePct, total: visits(i.visits) }) : headline;
        const vars = { start, pct: Math.abs(i.changePct ?? 0), previous: n(i.previousSessions), versus };
        return (
          <>
            {i.changePct == null ? tx("{start}; {previous} {versus}.", vars) : i.changePct >= 0 ? tx("{start}, up {pct}% from {previous} {versus}.", vars) : tx("{start}, down {pct}% from {previous} {versus}.", vars)}
            {i.topProductId && ` ${t("Added most: {dish} ({visits}).", { dish: name(i.topProductId) || t("a removed dish"), visits: visits(i.topProductAdds) })}`}{" "}
            <span className="muted">{t("A reminder on the guest's phone, not an order.")}</span>
          </>
        );
      }
    }
  };
  return (
    <section className="card insights" aria-labelledby="insights-title">
      <h2 id="insights-title">{t("Insights")}</h2>
      {items.length === 0 ? (
        <p className="muted">{t("Nothing stands out yet. Trends need at least 100 views of a dish in both periods.")}</p>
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
            <span>{names[r.value] ? t(names[r.value]!) : r.value.toUpperCase()}</span>
            <span className="share-bar" aria-hidden="true">
              <span style={{ width: `${pct}%` }} />
            </span>
            <span className="num">
              {n(r.sessions)} <span className="muted">· {total >= 30 ? `${pct}%` : t("few visits")}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function When({ d }: { d: Distribution }) {
  const tz = d.timezone === "Africa/Cairo" ? t("Cairo time") : d.timezone;
  return (
    <Section title={t("When and how guests visit")} hint={t("Times are {tz} ({zone}), by the hour each visit started.", { tz, zone: d.timezone })}>
      <div className="dist-grid">
        <div className="card dist-wide">
          <h3>{t("By hour of day")}</h3>
          <Bars
            label={t("Visits by hour of day, {tz}", { tz })}
            rows={d.byHour.map((h) => ({ key: String(h.hour), label: String(h.hour).padStart(2, "0"), value: h.sessions, title: t("{hour}:00–{hour}:59: {visits}", { hour: String(h.hour).padStart(2, "0"), visits: visits(h.sessions) }) }))}
          />
        </div>
        <div className="card">
          <h3>{t("By day of the week")}</h3>
          <p className="muted small">{t("Average visits per day, so a weekday that occurs more often in the period isn't favoured.")}</p>
          <Bars
            label={t("Average visits per weekday")}
            rows={[6, 7, 1, 2, 3, 4, 5].map((wd) => {
              const r = d.byWeekday.find((x) => x.weekday === wd)!;
              const avg = r.days ? Math.round(r.sessions / r.days) : 0;
              const day = t(WEEKDAYS[wd - 1]!);
              return { key: String(wd), label: day, value: avg, title: tn(r.days, "{day}: {avg} a day on average ({total} over {n} day)", "{day}: {avg} a day on average ({total} over {n} days)", { day, avg: visits(avg), total: visits(r.sessions) }) };
            })}
          />
        </div>
        <div className="card">
          <h3>{t("Menu language")}</h3>
          <p className="muted small">{t("The language the menu opened in.")}</p>
          <Shares rows={d.languages} names={LANGUAGES} />
        </div>
        <div className="card">
          <h3>{t("Device")}</h3>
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
  const label = t(TREND_METRICS.find((m) => m.key === metric)!.label);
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
        <h2>{t("Day by day")}</h2>
        <Select value={metric} onChange={(e) => setMetric(e.target.value as typeof metric)} aria-label={t("Figure to chart")}>
          {TREND_METRICS.map((m) => (
            <option key={m.key} value={m.key}>
              {t(m.label)}
            </option>
          ))}
        </Select>
      </div>
      <svg className="trend" viewBox={`0 0 ${w} ${h + 22}`} role="img" aria-label={t("{figure} per day, highest {max}", { figure: label, max: n(max) })}>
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
            {t("Download CSV")}
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

const Empty = () => <p className="muted">{t("Nothing recorded in this period.")}</p>;

/** Long lists start short; the whole list is one tap away (and always in the CSV). */
const SHORT_LIST = 10;
function useShowAll() {
  const [all, setAll] = useState<Record<string, boolean>>({});
  return {
    take: <T,>(key: string, rows: T[]) => (all[key] ? rows : rows.slice(0, SHORT_LIST)),
    more: (key: string, total: number) =>
      total > SHORT_LIST && (
        <button className="ghost" onClick={() => setAll((a) => ({ ...a, [key]: !a[key] }))}>
          {all[key] ? t("Show fewer") : t("Show all {n}", { n: total })}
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
  const title = scope.kind === "platform" ? t("All restaurants") : scope.kind === "brand" ? nm(brand) || t("Brand") : `${nm(branch) || t("Branch")} · ${nm(brand)}`;
  // File names stay English whatever the language on screen.
  const titleEn = scope.kind === "brand" ? (brand?.nameEn ?? "Brand") : `${branch?.nameEn ?? "Branch"} · ${brand?.nameEn ?? ""}`;
  const slug = (scope.kind === "platform" ? "all-restaurants" : titleEn).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const csv = places.canExport ? (what: string, rows: Record<string, unknown>[]) => () => downloadCsv(`${slug}-${what}-${range.from}-to-${range.to}`, rows) : undefined;

  const { data, error } = useLoad(async () => {
    const q = (view: string) => get<unknown>(`/analytics${path}/${view}?${range.apiQuery}`);
    // Bring today's figures up to the last few minutes first; old figures are still worth showing if it fails.
    if (range.to >= cairoToday()) await api("POST", "/analytics/refresh").catch(() => undefined);
    const [summary, insights, distribution, daily, dishes, searches, orderList] = await Promise.all([q("summary"), q("insights"), q("distribution"), q("daily"), q("dishes"), q("searches"), q("orderlist")]);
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
      orderList: orderList as OrderListUse,
      brands: (extra as { brands?: BrandRow[] }).brands,
      branches: (extra as { branches?: BranchRow[] }).branches,
      categories: (extra as { categories?: { categoryId: string; views: number }[] }).categories,
      promotions: (extra as { promotions?: PromotionRow[] }).promotions,
      names: new Map(labels.flatMap((l) => [...l.products, ...l.categories, ...l.promotions]).map((x) => [x.id, x])),
    };
  }, [path, range.apiQuery]);

  const list = useShowAll();
  const name = (id: string) => nm(data?.names.get(id)) || <span className="muted">{t("Removed dish or section")}</span>;
  const nameText = (id: string) => nm(data?.names.get(id));
  const branchName = (id: string) => nm(brandOf(id)?.branches.find((x) => x.id === id)) || id;
  const brandName = (id: string) => nm(places.brands.find((b) => b.id === id)) || id;

  return (
    <>
      <div className="page-head">
        <div>
          <p className="muted small crumbs">
            {places.superAdmin && scope.kind !== "platform" && <Link to={`${base}?${range.query}`}>{t("All restaurants")}</Link>}
            {places.superAdmin && scope.kind !== "platform" && " / "}
            {scope.kind === "branch" && brand?.wholeBrand && <Link to={`${base}/brands/${brand.id}?${range.query}`}>{nm(brand)}</Link>}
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
        <Loading what={t("figures")} />
      ) : (
        <>
          <Freshness s={data.summary} />
          <Insights items={data.insights} name={nameText} versus={range.versus} />
          <SummaryCards s={data.summary} versus={range.versus} />
          <Trend days={data.daily} />
          <When d={data.distribution} />

          {data.brands && (
            <Section title={t("Brands, ranked by visits")} hint={t("Rates are per visit, so a busy brand doesn't rank first just for being busy.")} onCsv={csv?.("brands", data.brands.map((b) => ({ brand: brandName(b.brandId), branches: b.branches, visits: b.sessions, dishViews: b.dishViews, openedAfterSeeingPct: rateText(b.viewRate), visitsWithInterestPct: rateText(b.engagedRate), searchesFoundNothingPct: rateText(b.failedSearchRate), orderListVisits: b.orderListSessions })))}>
              {data.brands.length === 0 ? <Empty /> : (
                <table className="table card">
                  <thead>
                    <tr>
                      <th>{t("Brand")}</th>
                      <th className="num">{t("Branches")}</th>
                      <th className="num">{t("Visits")}</th>
                      <th className="num">{t("Dish views")}</th>
                      <th className="num">{t("Opened after seeing")}</th>
                      <th className="num">{t("Visits with interest")}</th>
                      <th className="num">{t("Searches that found nothing")}</th>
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
            <Section title={scope.kind === "platform" ? t("Branches, ranked by visits") : t("Branches side by side")} hint={t("Rates are per visit, so a busy branch doesn't look better just for being busy.")} onCsv={csv?.("branches", data.branches.map((b) => ({ branch: branchName(b.branchId), brand: brandName(b.brandId), visits: b.sessions, dishViews: b.dishViews, openedAfterSeeingPct: rateText(b.viewRate), visitsWithInterestPct: rateText(b.engagedRate), searchesFoundNothingPct: rateText(b.failedSearchRate), orderListVisits: b.orderListSessions })))}>
              {data.branches.length === 0 ? <Empty /> : (
                <table className="table card">
                  <thead>
                    <tr>
                      <th>{t("Branch")}</th>
                      {scope.kind === "platform" && <th>{t("Brand")}</th>}
                      <th className="num">{t("Visits")}</th>
                      <th className="num">{t("Dish views")}</th>
                      <th className="num">{t("Opened after seeing")}</th>
                      <th className="num">{t("Visits with interest")}</th>
                      <th className="num">{t("Searches that found nothing")}</th>
                      <th className="num">{t("Order list visits")}</th>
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

          <Section title={t("Most viewed dishes")} hint={t("A view counts once per visit. 'Seen' means the dish was on screen for at least 2 seconds.")} onCsv={csv?.("dishes", data.dishes.map((d) => ({ dish: nameText(d.productId), views: d.views, seen: d.seen, openedAfterSeeingPct: rateText(d.viewRate), addedToOrderList: d.orderListAdds })))}>
            {data.dishes.length === 0 ? <Empty /> : (
              <table className="table card">
                <thead>
                  <tr>
                    <th>{t("Dish")}</th>
                    <th className="num">{t("Views")}</th>
                    <th className="num">{t("Seen")}</th>
                    <th className="num">{t("Opened after seeing")}</th>
                    <th className="num">{t("Added to Order list")}</th>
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

          <OrderListSection
            o={data.orderList}
            onCsv={csv?.("order-list", [{ visits: data.orderList.sessions, addedADish: data.orderList.addSessions, openedTheList: data.orderList.openSessions, checkedAfterAdding: data.orderList.addThenOpenSessions, tookADishOff: data.orderList.removeSessions, dishesAdded: data.orderList.dishesAdded }])}
          />

          {data.categories && (
            <Section title={t("Sections read")} hint={t("A section counts once per visit when a guest stayed on it for 3 seconds.")} onCsv={csv?.("sections", data.categories.map((c) => ({ section: nameText(c.categoryId), visits: c.views })))}>
              {data.categories.length === 0 ? <Empty /> : (
                <table className="table card">
                  <thead>
                    <tr>
                      <th>{t("Section")}</th>
                      <th className="num">{t("Visits that read it")}</th>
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

          <Section title={t("What guests searched for")} hint={t("The words a guest settled on. Words searched in only one visit are grouped under 'Other searches' to protect privacy.")} onCsv={csv?.("searches", [...data.searches.queries, { ...data.searches.other, query: t("Other searches") }].map((q) => ({ search: q.query, searches: q.searches, visits: q.sessions, notOnMenu: q.failedNotOnMenu, notAvailableNow: q.failedNotAvailableNow })))}>
            {data.searches.queries.length === 0 && data.searches.other.searches === 0 ? <Empty /> : (
              <table className="table card">
                <thead>
                  <tr>
                    <th>{t("Search")}</th>
                    <th className="num">{t("Searches")}</th>
                    <th className="num">{t("Visits")}</th>
                    <th className="num">{t("Found nothing: not on the menu")}</th>
                    <th className="num">{t("Found nothing: not available now")}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...list.take("searches", data.searches.queries), ...(data.searches.other.searches ? [data.searches.other] : [])].map((q) => (
                    <tr key={q.query ?? "other"}>
                      <td>{q.query ?? <em className="muted">{t("Other searches")}</em>}</td>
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
            <Section title={t("Promotions")} hint={t("Engaged = tapped the banner, or opened or saved a dish while it was on offer. Not a measure of sales.")} onCsv={csv?.("promotions", data.promotions.map((p) => ({ promotion: nameText(p.promotionId) || p.promotionId, visitsThatSawIt: p.exposedSessions, engagedVisits: p.engagedSessions, engagedPct: rateText(p.engagementRate), bannerTaps: p.bannerClicks })))}>
              {data.promotions.length === 0 ? <Empty /> : (
                <table className="table card">
                  <thead>
                    <tr>
                      <th>{t("Promotion")}</th>
                      <th className="num">{t("Visits that saw it")}</th>
                      <th className="num">{t("Engaged visits")}</th>
                      <th className="num">{t("Engaged")}</th>
                      <th className="num">{t("Banner taps")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.promotions.map((p) => (
                      <tr key={p.promotionId}>
                        <td>{nm(data.names.get(p.promotionId)) || <span className="muted">{t("Removed promotion")}</span>}</td>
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
    <Select value={current} onChange={(e) => go(e.target.value)} aria-label={t("Brand or branch")}>
      {places.superAdmin && <option value="">{t("All restaurants")}</option>}
      {places.brands.map((b) => (
        <optgroup key={b.id} label={places.superAdmin ? `${nm(b)} · ${b.organizationName}` : nm(b)}>
          {b.wholeBrand && <option value={`brand:${b.id}`}>{t("{name} (whole brand)", { name: nm(b) })}</option>}
          {b.branches.map((x) => (
            <option key={x.id} value={`branch:${x.id}`}>
              {nm(x)}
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
  if (!data.superAdmin && data.brands.length === 0) return <Notice>{t("You don't have access to analytics for any brand or branch. Ask an Owner if you need it.")}</Notice>;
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
      {(places) => (places.superAdmin ? <AnalyticsView scope={{ kind: "platform" }} places={places} base="/console/analytics" /> : <Notice>{t("Only a super admin can see every restaurant.")}</Notice>)}
    </WithPlaces>
  );
}
