/** The pilot reports in Egypt time; a per-branch timezone can replace this once branches store one. */
export const REPORTING_TZ = "Africa/Cairo";

function tzOffsetMs(t: number, tz: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(new Date(t))
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!, +parts.second!);
  return asUtc - Math.floor(t / 1000) * 1000;
}

/** UTC instants [start, end) of a local calendar day (YYYY-MM-DD) in `tz`. */
export function dayRange(day: string, tz = REPORTING_TZ): { start: number; end: number } {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const local = (yy: number, mm: number, dd: number) => {
    const guess = Date.UTC(yy, mm - 1, dd);
    const first = guess - tzOffsetMs(guess, tz);
    return guess - tzOffsetMs(first, tz);
  };
  return { start: local(y, m, d), end: local(y, m, d + 1) };
}

/** Local calendar day (YYYY-MM-DD) of an instant in `tz`. */
export function localDay(t: number, tz = REPORTING_TZ): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t));
}

/** Local hour (0-23) of an instant in `tz`. */
export function localHour(t: number, tz = REPORTING_TZ): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz, hourCycle: "h23", hour: "2-digit" }).format(new Date(t)));
}

/** Days from `from` to `to` inclusive. */
export function daysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}
