import { describe, expect, it } from "vitest";

import {
  resolveWeekStart,
  sqlWeekStart,
  weekKeyOfDateKey,
  weekShiftDays,
  weekStartOfDateKey,
  weekStartOfUtcDay,
  weekStartOfWeekKey,
} from "../week-start";

describe("resolveWeekStart", () => {
  it("pins the chosen day whatever the region", () => {
    expect(resolveWeekStart("MONDAY", ["en-US"])).toBe(1);
    expect(resolveWeekStart("SATURDAY", ["de-DE"])).toBe(6);
    expect(resolveWeekStart("SUNDAY", ["en-GB"])).toBe(7);
  });

  it("follows the first region under AUTO", () => {
    expect(resolveWeekStart("AUTO", ["en-US"])).toBe(7);
    expect(resolveWeekStart("AUTO", ["en", "en-GB"])).toBe(1);
  });

  it("is Monday under AUTO without a region (the server)", () => {
    expect(resolveWeekStart("AUTO")).toBe(1);
    expect(resolveWeekStart(null)).toBe(1);
    expect(resolveWeekStart(undefined, ["de"])).toBe(1);
  });
});

describe("week arithmetic", () => {
  // Wednesday 2 December 2026.
  const wed = "2026-12-02";

  it("finds the first day of the week", () => {
    expect(weekStartOfDateKey(wed, 1)).toBe("2026-11-30");
    expect(weekStartOfDateKey(wed, 7)).toBe("2026-11-29");
    expect(weekStartOfDateKey(wed, 6)).toBe("2026-11-28");
    // A first day is its own week's start.
    expect(weekStartOfDateKey("2026-11-29", 7)).toBe("2026-11-29");
    expect(weekStartOfDateKey("2026-11-28", 6)).toBe("2026-11-28");
  });

  it("does the same on a UTC midnight", () => {
    const at = new Date("2026-12-02T00:00:00Z");
    expect(weekStartOfUtcDay(at, 7).toISOString()).toBe(
      "2026-11-29T00:00:00.000Z",
    );
  });

  it("keys a week and turns the key back into its first day", () => {
    for (const first of [1, 6, 7] as const) {
      for (let i = 0; i < 400; i++) {
        const day = new Date(Date.UTC(2026, 0, 1 + i))
          .toISOString()
          .slice(0, 10);
        const key = weekKeyOfDateKey(day, first);
        expect(weekStartOfWeekKey(key, first)).toBe(
          weekStartOfDateKey(day, first),
        );
      }
    }
  });

  it("keeps ISO week keys for a Monday start", () => {
    expect(weekKeyOfDateKey("2026-12-31", 1)).toBe("2026-W53");
    expect(weekKeyOfDateKey("2027-01-04", 1)).toBe("2027-W01");
  });

  it("shifts the SQL trunc by whole days", () => {
    expect(weekShiftDays(1)).toBe(0);
    expect(weekShiftDays(7)).toBe(1);
    expect(weekShiftDays(6)).toBe(2);
    expect(sqlWeekStart("d", 1)).toBe("date_trunc('week', d)");
    expect(sqlWeekStart("d", 7)).toBe(
      "(date_trunc('week', d + interval '1 days') - interval '1 days')",
    );
  });
});
