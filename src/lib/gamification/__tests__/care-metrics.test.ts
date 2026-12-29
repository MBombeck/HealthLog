/**
 * v1.16.1 — care-routine metric helpers.
 *
 * Pins:
 *   - weekly measurement consistency: Monday-anchored weeks, the
 *     ≥5-distinct-days threshold, consecutive-week runs, and the
 *     completion day key (the 5th active day of the run's final week).
 */
import { describe, it, expect } from "vitest";

import { getWeeklyConsistency } from "../care-metrics";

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
