import { describe, expect, it } from "vitest";

import {
  nutrientChartBucket,
  nutrientChartPoints,
  type NutrientChartDay,
} from "@/lib/nutrients/chart-points";
import { shiftDateKey } from "@/lib/tz/format";

/** `n` days from 2026-01-05 (a Monday), today last. */
function days(
  n: number,
  amountOf: (i: number) => number | null,
): NutrientChartDay[] {
  return Array.from({ length: n }, (_, i) => {
    const amount = amountOf(i);
    return {
      day: shiftDateKey("2026-01-05", i),
      amount: amount ?? 0,
      logged: amount !== null,
      partial: i === n - 1,
    };
  });
}

describe("nutrientChartPoints", () => {
  it("draws a bar a day on a fixed tab, nothing for a missing day, nothing for today", () => {
    const { bucket, points } = nutrientChartPoints(
      days(5, (i) => (i === 1 ? null : i === 2 ? 0 : 10)),
      { range: 30, firstDay: null, weekStart: 1 },
    );
    expect(bucket).toBe("day");
    expect(points.map((p) => p.amount)).toEqual([10, null, 0, 10]);
  });

  it("starts at the record's first day", () => {
    const { points } = nutrientChartPoints(
      days(5, () => 10),
      { range: 30, firstDay: "2026-01-07", weekStart: 1 },
    );
    expect(points[0].key).toBe("2026-01-07");
  });

  it("folds All past 90 days into weekly means per logged day", () => {
    // 120 days; the first week logs 10 on three days and 40 on one.
    const { bucket, points } = nutrientChartPoints(
      days(121, (i) => (i < 7 ? (i === 3 ? 40 : i < 3 ? 10 : null) : 20)),
      { range: 0, firstDay: null, weekStart: 1 },
    );
    expect(bucket).toBe("week");
    expect(points[0]).toEqual({ key: "2026-01-05", amount: 17.5, count: 4 });
    expect(points[1]).toMatchObject({ amount: 20, count: 7 });
  });

  it("follows the account's week start", () => {
    const { points } = nutrientChartPoints(
      days(121, () => 10),
      { range: 0, firstDay: null, weekStart: 7 },
    );
    // 2026-01-05 is a Monday: its Sunday-start week began on the 4th.
    expect(points[0].key).toBe("2026-01-04");
  });
});

describe("nutrientChartBucket", () => {
  it("keeps the fixed tabs daily and ladders All by span", () => {
    expect(nutrientChartBucket(90, 90)).toBe("day");
    expect(nutrientChartBucket(0, 90)).toBe("day");
    expect(nutrientChartBucket(0, 91)).toBe("week");
    expect(nutrientChartBucket(0, 731)).toBe("month");
  });
});
