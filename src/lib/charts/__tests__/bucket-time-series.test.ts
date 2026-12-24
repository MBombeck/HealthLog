import { describe, expect, it } from "vitest";

import { bucketTimeSeries, type BucketInputPoint } from "../bucket-time-series";
import { pickRangeBucket } from "../range-grain";

const dayMs = 24 * 60 * 60 * 1000;

/** The All tab's grain for `points`, as the charts pass it in. */
const allGrain = (points: BucketInputPoint[]) =>
  pickRangeBucket(
    0,
    points.map((p) => Number(p.timestamp)),
  );

function dailyAt(start: Date, day: number, value: number): BucketInputPoint {
  return {
    timestamp: start.getTime() + day * dayMs,
    values: { weight: value },
  };
}

describe("a point is its calendar day, whatever the reader's zone", () => {
  // The charts anchor a day at noon UTC, the Coach's table at UTC midnight.
  // Read back in a profile zone, noon UTC is already the next day from UTC+12
  // on: Sunday joined the week after, the last of the month the month after.
  const days = Array.from({ length: 14 }, (_, i) => Date.UTC(2026, 11, 7 + i));

  it.each([
    ["noon", 12],
    ["midnight", 0],
  ])("folds two weeks of days anchored at %s into two weeks", (_, hour) => {
    const out = bucketTimeSeries(
      days.map((day, i) => ({
        timestamp: day + hour * 3_600_000,
        values: { v: i },
      })),
      { bucket: "week", weekStart: 1 },
    );
    expect(
      out.points.map((p) => new Date(p.timestamp).toISOString().slice(0, 10)),
    ).toEqual(["2026-12-07", "2026-12-14"]);
    expect(out.points.map((p) => p.counts.v)).toEqual([7, 7]);
    expect(out.points.map((p) => p.values.v)).toEqual([3, 10]);
  });

  it("keeps the last of a month in its month", () => {
    const out = bucketTimeSeries(
      [{ timestamp: Date.UTC(2026, 10, 30, 12), values: { v: 1 } }],
      { bucket: "month", weekStart: 1 },
    );
    expect(out.points[0].timestamp).toBe(Date.UTC(2026, 10, 1));
  });
});

describe("bucketTimeSeries()", () => {
  const start = new Date("2025-01-06T00:00:00Z"); // Monday

  it("preserves daily granularity for ranges <= 90 days", () => {
    const points = [0, 1, 2, 30, 89].map((d) => dailyAt(start, d, 80 + d));
    const result = bucketTimeSeries(points, {
      bucket: allGrain(points),
      weekStart: 1,
    });
    expect(result.bucket).toBe("day");
    expect(result.points).toHaveLength(5);
  });

  it("rolls 91-730 days into weekly buckets", () => {
    // 200-day window with one observation per day → ~28 weekly buckets.
    const points = Array.from({ length: 200 }, (_, i) =>
      dailyAt(start, i, 80 + (i % 5)),
    );
    const result = bucketTimeSeries(points, {
      bucket: allGrain(points),
      weekStart: 1,
    });
    expect(result.bucket).toBe("week");
    // 200 / 7 ≈ 28.5 — first/last weeks may be partial → 29 distinct keys.
    expect(result.points.length).toBeGreaterThanOrEqual(28);
    expect(result.points.length).toBeLessThanOrEqual(30);
    // Means must use only days that had data (no zero-pad).
    expect(
      result.points.every((p) => Object.values(p.values).every((v) => v >= 80)),
    ).toBe(true);
  });

  it("rolls > 730 days into calendar-month buckets", () => {
    // 800 daily points, value = 100.
    const points = Array.from({ length: 800 }, (_, i) =>
      dailyAt(start, i, 100),
    );
    const result = bucketTimeSeries(points, {
      bucket: allGrain(points),
      weekStart: 1,
    });
    expect(result.bucket).toBe("month");
    // ~26 calendar months
    expect(result.points.length).toBeGreaterThanOrEqual(25);
    expect(result.points.length).toBeLessThanOrEqual(28);
    // Mean of constant series stays constant.
    expect(result.points.every((p) => p.values.weight === 100)).toBe(true);
    // Counts add up to 800.
    const total = result.points.reduce((sum, p) => sum + p.counts.weight, 0);
    expect(total).toBe(800);
  });

  it("skips empty buckets entirely (no zero-baseline)", () => {
    // Two days far apart; the gap weeks must not appear.
    const points: BucketInputPoint[] = [
      { timestamp: start.getTime(), values: { weight: 80 } },
      { timestamp: start.getTime() + 200 * dayMs, values: { weight: 90 } },
    ];
    const result = bucketTimeSeries(points, {
      bucket: "week",
      weekStart: 1,
    });
    expect(result.points).toHaveLength(2);
    expect(result.points.map((p) => p.values.weight)).toEqual([80, 90]);
  });

  it("handles multiple metrics independently", () => {
    const points: BucketInputPoint[] = [
      { timestamp: start.getTime(), values: { sys: 130, dia: 80 } },
      { timestamp: start.getTime() + dayMs, values: { sys: 140 } }, // dia missing
      { timestamp: start.getTime() + 2 * dayMs, values: { dia: 78 } }, // sys missing
    ];
    const result = bucketTimeSeries(points, {
      bucket: "week",
      weekStart: 1,
    });
    expect(result.points).toHaveLength(1);
    const point = result.points[0];
    expect(point.counts.sys).toBe(2);
    expect(point.counts.dia).toBe(2);
    expect(point.values.sys).toBe(135); // (130+140)/2
    expect(point.values.dia).toBe(79); // (80+78)/2
  });

  it("respects the explicit bucket override", () => {
    const points = [0, 1, 2].map((d) => dailyAt(start, d, 80));
    const result = bucketTimeSeries(points, {
      bucket: "month",
      weekStart: 1,
    });
    expect(result.bucket).toBe("month");
    expect(result.points).toHaveLength(1);
  });
});

describe("bucketTimeSeries() week start", () => {
  // Saturday 4, Sunday 5 and Monday 6 January 2025, noon UTC.
  const days = ["2025-01-04", "2025-01-05", "2025-01-06"].map((day, i) => ({
    timestamp: new Date(`${day}T12:00:00Z`),
    values: { v: i + 1 },
  }));
  const starts = (weekStart: 1 | 6 | 7) =>
    bucketTimeSeries(days, {
      bucket: "week",
      weekStart,
    }).points.map((p) => new Date(p.timestamp).toISOString().slice(0, 10));

  it("cuts Monday weeks", () => {
    expect(starts(1)).toEqual(["2024-12-30", "2025-01-06"]);
  });

  it("cuts Sunday weeks", () => {
    expect(starts(7)).toEqual(["2024-12-29", "2025-01-05"]);
  });

  it("cuts Saturday weeks", () => {
    expect(starts(6)).toEqual(["2025-01-04"]);
  });
});
