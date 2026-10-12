import type { Schedule, WeeklyWindow } from "./api";
import { lang, locale, t } from "./i18n";

/** Sunday is 0, as the API counts days. Egyptian weeks start on Saturday, so the editor does too. Shown through t(). */
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const day = (d: number) => t(DAYS[d]!);
/** Arabic lists take the Arabic comma and semicolon. */
const comma = () => (lang() === "ar" ? "، " : ", ");
const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5];

const localDate = (t: string) => new Date(`${t}:00Z`).toLocaleString(locale(), { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" });

/** Days in week order, with runs joined: [6,0,1,2,3,4] reads "Sat–Thu". */
function daysText(days: number[]) {
  if (days.length === 7) return t("Every day");
  const order = WEEK_ORDER.filter((d) => days.includes(d));
  const runs: number[][] = [];
  for (const d of order) {
    const last = runs.at(-1);
    if (last && WEEK_ORDER.indexOf(d) === WEEK_ORDER.indexOf(last.at(-1)!) + 1) last.push(d);
    else runs.push([d]);
  }
  return runs.map((r) => (r.length > 2 ? `${day(r[0]!)}–${day(r.at(-1)!)}` : r.map(day).join(comma()))).join(comma());
}

/** One line describing when something is on, in the branch's own time. */
export function scheduleText(s: Schedule | null | undefined): string {
  if (!s || (!s.from && !s.until && !s.weekly?.length)) return t("Always on");
  const parts: string[] = [];
  for (const w of s.weekly ?? []) parts.push(t(w.end <= w.start ? "{days} {start}–{end} (next day)" : "{days} {start}–{end}", { days: daysText(w.days), start: w.start, end: w.end }));
  if (s.from) parts.push(t("from {date}", { date: localDate(s.from) }));
  if (s.until) parts.push(t("until {date}", { date: localDate(s.until) }));
  return parts.join(lang() === "ar" ? "؛ " : "; ");
}

/** The API stores nothing for "always"; send null instead of an empty object. */
export function cleanSchedule(s: Schedule): Schedule | null {
  const out: Schedule = {};
  if (s.from) out.from = s.from;
  if (s.until) out.until = s.until;
  if (s.weekly?.length) out.weekly = s.weekly;
  return Object.keys(out).length ? out : null;
}

/**
 * Edit when a menu or offer is on: optional start and end dates, and optional weekly hours.
 * No hours means all day. Times are the branch's local time; an end before the start runs past midnight.
 */
export function ScheduleEditor({ value, onChange, disabled }: { value: Schedule; onChange: (s: Schedule) => void; disabled?: boolean }) {
  const weekly = value.weekly ?? [];
  const setWindow = (i: number, w: Partial<WeeklyWindow>) => onChange({ ...value, weekly: weekly.map((x, n) => (n === i ? { ...x, ...w } : x)) });
  const toggleDay = (i: number, d: number) => {
    const days = weekly[i]!.days;
    setWindow(i, { days: days.includes(d) ? days.filter((x) => x !== d) : [...days, d].sort((a, b) => a - b) });
  };

  return (
    <fieldset className="schedule" disabled={disabled}>
      <legend className="label">{t("When it's on")}</legend>
      <div className="grid-2">
        <label>
          {t("Starts (optional)")}
          <input type="datetime-local" value={value.from ?? ""} onChange={(e) => onChange({ ...value, from: e.target.value || null })} />
        </label>
        <label>
          {t("Ends (optional)")}
          <input type="datetime-local" value={value.until ?? ""} onChange={(e) => onChange({ ...value, until: e.target.value || null })} />
        </label>
      </div>
      {weekly.length === 0 ? (
        <p className="muted small">{value.from || value.until ? t("All day, every day between those dates.") : t("All day, every day.")}</p>
      ) : (
        weekly.map((w, i) => (
          <div key={i} className="window">
            <div className="chips" role="group" aria-label={t("Days")}>
              {WEEK_ORDER.map((d) => (
                <button type="button" key={d} className={`chip${w.days.includes(d) ? " on" : ""}`} aria-pressed={w.days.includes(d)} onClick={() => toggleDay(i, d)}>
                  {day(d)}
                </button>
              ))}
            </div>
            <div className="window-times">
              <label>
                {t("From")}
                <input type="time" value={w.start} onChange={(e) => setWindow(i, { start: e.target.value })} required />
              </label>
              <label>
                {t("To")}
                <input type="time" value={w.end} onChange={(e) => setWindow(i, { end: e.target.value })} required />
              </label>
              <button type="button" className="ghost" onClick={() => onChange({ ...value, weekly: weekly.filter((_, n) => n !== i) })}>
                {t("Remove")}
              </button>
            </div>
            {w.end && w.start && w.end <= w.start && <small className="muted">{t("Runs past midnight into the next day.")}</small>}
          </div>
        ))
      )}
      <div>
        <button type="button" className="ghost" onClick={() => onChange({ ...value, weekly: [...weekly, { days: [0, 1, 2, 3, 4, 5, 6], start: "12:00", end: "17:00" }] })}>
          {weekly.length ? t("Add more hours") : t("Only at certain hours")}
        </button>
      </div>
    </fieldset>
  );
}
