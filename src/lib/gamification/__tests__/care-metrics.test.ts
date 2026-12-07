/**
 * v1.16.1 — care-routine metric helpers.
 *
 * Pins:
 *   - miss-free day qualification: resolved (taken or deliberately
 *     skipped) days qualify, any auto-missed slot disqualifies the day,
 *     pending-only days stay out of the series entirely;
 *   - weekly measurement consistency: Monday-anchored weeks, the
 *     ≥5-distinct-days threshold, consecutive-week runs, and the
 *     completion day key (the 5th active day of the run's final week).
 */
import { describe, it, expect } from "vitest";

import { calculateLongestStreak } from "../achievements";
import {
  getMissFreeDayKeys,
  getWeeklyConsistency,
  type CareIntakeEventRecord,
} from "../care-metrics";

function event(
  isoDay: string,
  overrides: Partial<CareIntakeEventRecord> = {},
): CareIntakeEventRecord {
  return {
    // 10:00 UTC sits mid-day in Europe/Berlin both winter and summer,
    // so the Berlin day key always equals `isoDay`.
    scheduledFor: new Date(`${isoDay}T10:00:00Z`),
    takenAt: new Date(`${isoDay}T10:05:00Z`),
    skipped: false,
    autoMissed: false,
    ...overrides,
  };
}

describe("getMissFreeDayKeys", () => {
  it("qualifies days where every resolved slot landed without an auto-miss", () => {
    const keys = getMissFreeDayKeys([
      event("2026-05-01"),
      event("2026-05-02"),
      event("2026-05-03"),
    ]);
    expect(keys).toEqual(["2026-05-01", "2026-05-02", "2026-05-03"]);
    expect(calculateLongestStreak(keys)).toBe(3);
  });

  it("disqualifies a day with any auto-missed slot, breaking the streak", () => {
    const keys = getMissFreeDayKeys([
      event("2026-05-01"),
      event("2026-05-02"),
      // Second slot of the day forgotten → the whole day is out.
      event("2026-05-02", { takenAt: null, autoMissed: true }),
      event("2026-05-03"),
    ]);
    expect(keys).toEqual(["2026-05-01", "2026-05-03"]);
    expect(calculateLongestStreak(keys)).toBe(1);
  });

  it("counts a deliberate skip as a resolved day (a planned break is not a miss)", () => {
    const keys = getMissFreeDayKeys([
      event("2026-05-01"),
      event("2026-05-02", { takenAt: null, skipped: true }),
      event("2026-05-03"),
    ]);
    expect(calculateLongestStreak(keys)).toBe(3);
  });

  it("leaves a pending-only day out of the series without counting it as a miss", () => {
    const keys = getMissFreeDayKeys([
      event("2026-05-01"),
      // Today: slot exists but is unresolved — not yet decided.
      event("2026-05-02", { takenAt: null }),
    ]);
    expect(keys).toEqual(["2026-05-01"]);
  });

  it("buckets by the CALLER's timezone when supplied (DATAINT M4)", () => {
    // 2026-05-01T23:30:00Z: Berlin (CEST, UTC+2) reads 2026-05-02T01:30 —
    // the NEXT day. A resolved slot at that instant must key to 05-01 for
    // an America/New_York (UTC-4 in May) caller, not 05-02.
    const lateEvent: CareIntakeEventRecord = {
      scheduledFor: new Date("2026-05-01T23:30:00Z"),
      takenAt: new Date("2026-05-01T23:35:00Z"),
      skipped: false,
      autoMissed: false,
    };
    const berlinDefault = getMissFreeDayKeys([lateEvent]);
    const newYork = getMissFreeDayKeys([lateEvent], "America/New_York");
    expect(berlinDefault).toEqual(["2026-05-02"]);
    expect(newYork).toEqual(["2026-05-01"]);
  });
});

describe("getWeeklyConsistency", () => {
  /** Mon 2026-05-04 .. Sun 2026-05-10 is one Berlin/ISO week. */
  function weekDays(mondayIso: string, count: number): string[] {
    const [y, m, d] = mondayIso.split("-").map(Number);
    return Array.from({ length: count }, (_, i) => {
      const date = new Date(Date.UTC(y, m - 1, d + i));
      return date.toISOString().slice(0, 10);
    });
  }

  it("counts consecutive weeks with at least minDaysPerWeek distinct days", () => {
    const days = [
      ...weekDays("2026-05-04", 5),
      ...weekDays("2026-05-11", 6),
      ...weekDays("2026-05-18", 5),
      ...weekDays("2026-05-25", 5),
    ];
    const result = getWeeklyConsistency(days, 5, 4, 1);
    expect(result.longestRunWeeks).toBe(4);
    // The run completes on the 5th active day of the 4th week.
    expect(result.completionDayKey).toBe("2026-05-29");
  });

  it("counts the weeks from the account's first day of the week (#1809)", () => {
    // Sunday to Thursday, four weeks running: four qualifying weeks from
    // Sunday. Cut from Monday, the first Sunday and the last Monday to
    // Thursday stand alone, so only three weeks reach five days.
    const days = [
      "2026-05-03",
      "2026-05-10",
      "2026-05-17",
      "2026-05-24",
    ].flatMap((sunday) => weekDays(sunday, 5));
    expect(getWeeklyConsistency(days, 5, 4, 7)).toEqual({
      longestRunWeeks: 4,
      completionDayKey: "2026-05-28",
    });
    expect(getWeeklyConsistency(days, 5, 4, 1)).toEqual({
      longestRunWeeks: 3,
      completionDayKey: null,
    });
  });

  it("a 4-day week breaks the run and resets it", () => {
    const days = [
      ...weekDays("2026-05-04", 5),
      ...weekDays("2026-05-11", 4), // below threshold
      ...weekDays("2026-05-18", 5),
      ...weekDays("2026-05-25", 5),
    ];
    const result = getWeeklyConsistency(days, 5, 4, 1);
    expect(result.longestRunWeeks).toBe(2);
    expect(result.completionDayKey).toBeNull();
  });

  it("a calendar gap between qualifying weeks breaks the run", () => {
    const days = [
      ...weekDays("2026-05-04", 5),
      // 2026-05-11 week missing entirely.
      ...weekDays("2026-05-18", 5),
    ];
    const result = getWeeklyConsistency(days, 5, 4, 1);
    expect(result.longestRunWeeks).toBe(1);
  });

  it("duplicate day keys within a week count once", () => {
    const days = [
      ...weekDays("2026-05-04", 3),
      ...weekDays("2026-05-04", 3), // duplicates
    ];
    const result = getWeeklyConsistency(days, 5, 4, 1);
    expect(result.longestRunWeeks).toBe(0);
  });

  it("handles an empty series", () => {
    const result = getWeeklyConsistency([], 5, 4, 1);
    expect(result).toEqual({ longestRunWeeks: 0, completionDayKey: null });
  });
});
