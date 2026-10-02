/**
 * One scheduling engine for menus and promotions (PRD sections 4 and 5).
 *
 * Times are branch wall-clock times in the branch's IANA timezone (default Africa/Cairo), so
 * "breakfast until 12:00" stays 12:00 through daylight-saving changes. Intervals are [start, end):
 * a window ending at 12:00 is no longer active at 12:00.
 */

/** Local date-time, "YYYY-MM-DDTHH:MM". */
export type LocalDateTime = string;
/** Local time of day, "HH:MM" ("24:00" allowed as an end). */
export type LocalTime = string;

/**
 * Recurring weekly hours. days: 0 = Sunday … 6 = Saturday, the day the window starts on.
 * An end earlier than the start runs past midnight: Friday 22:00–02:00 ends Saturday 02:00.
 */
export interface WeeklyWindow {
  days: number[];
  start: LocalTime;
  end: LocalTime;
}

/** Every part is optional. No parts at all means always on. */
export interface Schedule {
  /** Active from this local date-time (inclusive). */
  from?: LocalDateTime | null;
  /** Active until this local date-time (exclusive). */
  until?: LocalDateTime | null;
  /** Only during these hours. Empty or missing means all day. */
  weekly?: WeeklyWindow[] | null;
}

export const DEFAULT_TIMEZONE = "Africa/Cairo";

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const TIME = /^(\d{2}):(\d{2})$/;

const minutesOf = (t: LocalTime) => {
  const m = TIME.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
};

/** Problems with a schedule, in plain language. Empty when it is valid. */
export function scheduleProblems(s: Schedule | null | undefined): string[] {
  if (!s) return [];
  const out: string[] = [];
  const validDateTime = (v: string) => {
    const m = DATE_TIME.exec(v);
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!));
    return d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]! && +m[4]! < 24 && +m[5]! < 60;
  };
  if (s.from && !validDateTime(s.from)) out.push(`Start "${s.from}" must look like 2026-10-01T09:00`);
  if (s.until && !validDateTime(s.until)) out.push(`End "${s.until}" must look like 2026-10-31T23:00`);
  if (s.from && s.until && s.from >= s.until) out.push("The end must be after the start");
  for (const w of s.weekly ?? []) {
    if (!Array.isArray(w.days) || !w.days.length || w.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) out.push("Each weekly window needs days from 0 (Sunday) to 6 (Saturday)");
    const a = minutesOf(w.start);
    const b = minutesOf(w.end);
    if (!(a >= 0 && a < 24 * 60)) out.push(`Start time "${w.start}" must look like 08:00`);
    if (!(b >= 0 && b <= 24 * 60)) out.push(`End time "${w.end}" must look like 12:00`);
    if (a === b) out.push(`Window ${w.start}–${w.end} is empty. Use 00:00–24:00 for the whole day`);
  }
  return out;
}

/* ---------- time zone arithmetic (Intl only, so it runs the same on Workers and Node) ---------- */

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short" });
    formatters.set(tz, f);
  }
  return f;
}

export function isValidTimezone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Wall-clock reading of an instant in a timezone. */
export interface LocalParts {
  date: string; // YYYY-MM-DD
  minutes: number; // minutes since local midnight
  weekday: number; // 0 = Sunday
}

export function localParts(at: Date, tz: string): LocalParts {
  const parts = Object.fromEntries(formatter(tz).formatToParts(at).map((p) => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute), weekday: WEEKDAYS.indexOf(parts.weekday!) };
}

const pad = (n: number) => String(n).padStart(2, "0");
const localString = (p: LocalParts): LocalDateTime => `${p.date}T${pad(Math.floor(p.minutes / 60))}:${pad(p.minutes % 60)}`;

/** Offset of the timezone from UTC at an instant, in milliseconds. */
function offsetAt(ms: number, tz: string) {
  const p = Object.fromEntries(formatter(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!);
  return asUtc - (ms - (ms % 1000));
}

/**
 * The instant a local wall-clock time happens. A time skipped by a daylight-saving jump resolves to
 * the moment just after the jump; a repeated time resolves to its first occurrence.
 */
export function localToInstant(local: LocalDateTime, tz: string): Date {
  const m = DATE_TIME.exec(local);
  if (!m) throw new Error(`Bad local time ${local}`);
  const wall = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
  let t = wall - offsetAt(wall, tz);
  t = wall - offsetAt(t, tz);
  // In a skipped hour the wall time doesn't exist; the result then reads later than asked, which is what we want.
  return new Date(t);
}

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

/* ---------- evaluation ---------- */

function inWindow(w: WeeklyWindow, p: LocalParts): boolean {
  const start = minutesOf(w.start);
  const end = minutesOf(w.end);
  if (start < end) return w.days.includes(p.weekday) && p.minutes >= start && p.minutes < end;
  // Past midnight: the evening part on the start day, the early part on the next day.
  return (w.days.includes(p.weekday) && p.minutes >= start) || (w.days.includes((p.weekday + 6) % 7) && p.minutes < end);
}

/** Whether the schedule is on at this instant. A missing schedule is always on. */
export function isActive(s: Schedule | null | undefined, at: Date, tz: string): boolean {
  if (!s) return true;
  const p = localParts(at, tz);
  const local = localString(p);
  if (s.from && local < s.from) return false;
  if (s.until && local >= s.until) return false;
  if (!s.weekly?.length) return true;
  return s.weekly.some((w) => inWindow(w, p));
}

/**
 * The next instant after `at` when the schedule may switch on or off, or null if it never changes
 * again. Guests' pages refresh and caches expire at these moments.
 */
export function nextChange(s: Schedule | null | undefined, at: Date, tz: string): Date | null {
  if (!s) return null;
  const candidates: LocalDateTime[] = [];
  if (s.from) candidates.push(s.from);
  if (s.until) candidates.push(s.until);
  if (s.weekly?.length) {
    const today = localParts(at, tz).date;
    for (let i = -1; i <= 8; i++) {
      const date = addDays(today, i);
      const wd = weekdayOf(date);
      for (const w of s.weekly) {
        if (!w.days.includes(wd)) continue;
        const start = minutesOf(w.start);
        const end = minutesOf(w.end);
        candidates.push(`${date}T${w.start}`);
        const endDate = end <= start || end === 24 * 60 ? addDays(date, 1) : date;
        candidates.push(`${endDate}T${end === 24 * 60 ? "00:00" : w.end}`);
      }
    }
  }
  let best: number | null = null;
  for (const c of candidates) {
    const t = localToInstant(c, tz).getTime();
    if (t > at.getTime() && (best === null || t < best)) best = t;
  }
  return best === null ? null : new Date(best);
}

/** The earliest next change across several schedules. */
export function nextChangeOf(schedules: (Schedule | null | undefined)[], at: Date, tz: string): Date | null {
  let best: Date | null = null;
  for (const s of schedules) {
    const n = nextChange(s, at, tz);
    if (n && (!best || n < best)) best = n;
  }
  return best;
}

/**
 * Whether two schedules can ever be on at the same time. Used to block equal-priority promotions on
 * the same price. Errs towards "yes": when the date ranges meet and the weekly hours meet on any
 * weekday, they count as overlapping even if the shared dates happen to miss that weekday.
 */
export function schedulesOverlap(a: Schedule | null | undefined, b: Schedule | null | undefined): boolean {
  const from = [a?.from, b?.from].filter(Boolean).sort().at(-1);
  const until = [a?.until, b?.until].filter(Boolean).sort()[0];
  if (from && until && from >= until) return false;
  const wa = a?.weekly?.length ? a.weekly : null;
  const wb = b?.weekly?.length ? b.weekly : null;
  if (!wa || !wb) return true;
  const spans = (ws: WeeklyWindow[]) =>
    ws.flatMap((w) => {
      const start = minutesOf(w.start);
      let end = minutesOf(w.end);
      if (end <= start) end += 24 * 60;
      return w.days.map((d) => [d * 1440 + start, d * 1440 + end] as const);
    });
  const WEEK = 7 * 1440;
  const sa = spans(wa);
  const sb = spans(wb);
  for (const [a0, a1] of sa) {
    for (const [b0, b1] of sb) {
      // Compare on the weekly circle: shift b by a week either way to catch Saturday-night windows.
      for (const shift of [-WEEK, 0, WEEK]) if (a0 < b1 + shift && b0 + shift < a1) return true;
    }
  }
  return false;
}
