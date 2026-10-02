import { describe, expect, it } from "vitest";
import { isActive, localToInstant, nextChange, scheduleProblems, schedulesOverlap, type Schedule } from "./schedule";

const CAIRO = "Africa/Cairo";
const at = (local: string) => localToInstant(local, CAIRO);
const breakfast: Schedule = { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "08:00", end: "12:00" }] };

describe("isActive", () => {
  it("treats windows as [start, end): on at 08:00, off at 12:00", () => {
    expect(isActive(breakfast, at("2026-01-10T07:59"), CAIRO)).toBe(false);
    expect(isActive(breakfast, at("2026-01-10T08:00"), CAIRO)).toBe(true);
    expect(isActive(breakfast, at("2026-01-10T11:59"), CAIRO)).toBe(true);
    expect(isActive(breakfast, at("2026-01-10T12:00"), CAIRO)).toBe(false);
  });

  it("reads branch wall-clock time, in winter and in summer time", () => {
    // Cairo is UTC+2 in January and UTC+3 in July (daylight saving).
    expect(isActive(breakfast, new Date("2026-01-10T09:59:00Z"), CAIRO)).toBe(true);
    expect(isActive(breakfast, new Date("2026-01-10T10:00:00Z"), CAIRO)).toBe(false);
    expect(isActive(breakfast, new Date("2026-07-10T08:59:00Z"), CAIRO)).toBe(true);
    expect(isActive(breakfast, new Date("2026-07-10T09:00:00Z"), CAIRO)).toBe(false);
  });

  it("runs windows past midnight into the next day", () => {
    const late: Schedule = { weekly: [{ days: [5], start: "22:00", end: "02:00" }] }; // Friday night
    expect(isActive(late, at("2026-01-09T23:30"), CAIRO)).toBe(true); // Friday
    expect(isActive(late, at("2026-01-10T01:59"), CAIRO)).toBe(true); // Saturday early
    expect(isActive(late, at("2026-01-10T02:00"), CAIRO)).toBe(false);
    expect(isActive(late, at("2026-01-10T23:30"), CAIRO)).toBe(false); // Saturday night
  });

  it("combines a date range with weekly hours", () => {
    const ramadanIftar: Schedule = { from: "2026-02-18T00:00", until: "2026-03-20T00:00", weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "17:30", end: "21:00" }] };
    expect(isActive(ramadanIftar, at("2026-02-17T18:00"), CAIRO)).toBe(false);
    expect(isActive(ramadanIftar, at("2026-02-18T18:00"), CAIRO)).toBe(true);
    expect(isActive(ramadanIftar, at("2026-02-18T16:00"), CAIRO)).toBe(false);
    expect(isActive(ramadanIftar, at("2026-03-20T18:00"), CAIRO)).toBe(false);
  });

  it("is always on without a schedule", () => {
    expect(isActive(null, new Date(), CAIRO)).toBe(true);
    expect(isActive({}, new Date(), CAIRO)).toBe(true);
  });
});

describe("nextChange", () => {
  it("finds the next boundary as a real instant", () => {
    expect(nextChange(breakfast, at("2026-01-10T09:00"), CAIRO)?.toISOString()).toBe("2026-01-10T10:00:00.000Z");
    expect(nextChange(breakfast, at("2026-01-10T12:00"), CAIRO)?.toISOString()).toBe("2026-01-11T06:00:00.000Z");
  });

  it("follows the daylight-saving change", () => {
    // Summer time ends on the night of 29 October 2026; the next morning's 08:00 is UTC+2 again.
    expect(nextChange(breakfast, at("2026-10-29T13:00"), CAIRO)?.toISOString()).toBe("2026-10-30T06:00:00.000Z");
  });

  it("returns null when nothing changes again", () => {
    expect(nextChange({ until: "2026-01-01T00:00" }, at("2026-02-01T00:00"), CAIRO)).toBeNull();
    expect(nextChange(null, new Date(), CAIRO)).toBeNull();
  });
});

describe("schedulesOverlap", () => {
  it("separates lunch and dinner", () => {
    const lunch: Schedule = { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "12:00", end: "17:00" }] };
    const dinner: Schedule = { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], start: "17:00", end: "23:00" }] };
    expect(schedulesOverlap(lunch, dinner)).toBe(false);
    expect(schedulesOverlap(lunch, { weekly: [{ days: [3], start: "16:00", end: "18:00" }] })).toBe(true);
  });

  it("separates date ranges that don't meet, and catches a Saturday night running into Sunday", () => {
    expect(schedulesOverlap({ until: "2026-02-01T00:00" }, { from: "2026-02-01T00:00" })).toBe(false);
    expect(schedulesOverlap({ weekly: [{ days: [6], start: "23:00", end: "01:00" }] }, { weekly: [{ days: [0], start: "00:00", end: "00:30" }] })).toBe(true);
  });
});

describe("scheduleProblems", () => {
  it("rejects malformed and empty schedules", () => {
    expect(scheduleProblems({ from: "2026-02-30T00:00" })).toHaveLength(1);
    expect(scheduleProblems({ from: "2026-02-02T00:00", until: "2026-02-01T00:00" })).toHaveLength(1);
    expect(scheduleProblems({ weekly: [{ days: [7], start: "08:00", end: "08:00" }] })).toHaveLength(2);
    expect(scheduleProblems(breakfast)).toEqual([]);
  });
});
