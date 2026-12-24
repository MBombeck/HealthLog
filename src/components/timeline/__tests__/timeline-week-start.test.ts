/**
 * The timeline's weeks are cut twice: on the server, where the series fold
 * their days into weekly points (`bucketKey`), and in the browser, where the
 * selection bar, the tables and the chart find the point a day belongs to
 * (`bucketStart`) and draw the weekly lines (`gridTicks`). Both must start a
 * week on the same day, or a Sunday-start account reads every weekly series
 * as empty (#1809).
 */
import { describe, expect, it } from "vitest";

import { bucketKey, foldDays } from "@/lib/timeline/series";
import type { IsoWeekday } from "@/lib/week-start";

import { bucketValues } from "../series-format";
import { bucketStart, dayKey, dayNumber } from "../timeline-dates";
import { createScale } from "../timeline-geometry";
import { gridTicks } from "../timeline-grid";

const FMT = {
  year: (k: string) => k.slice(0, 4),
  monthShort: (k: string) => k.slice(5, 7),
  monthYear: (k: string) => k.slice(0, 7),
};

const DAYS = Array.from({ length: 60 }, (_, i) =>
  dayKey(dayNumber("2026-10-01") + i),
);

describe.each<[string, IsoWeekday]>([
  ["Monday", 1],
  ["Saturday", 6],
  ["Sunday", 7],
])("weeks starting on %s", (_name, weekStart) => {
  it("cut every day into the week the server folded it into", () => {
    for (const day of DAYS) {
      expect(bucketStart(day, "week", weekStart), day).toBe(
        bucketKey(day, "week", weekStart),
      );
    }
  });

  it("find the server's weekly point for any day of its week", () => {
    const cells = new Map(DAYS.map((d, i) => [d, { value: i, count: 1 }]));
    const points = foldDays(cells, "week", weekStart);
    const series = [{ key: "WEIGHT", unit: "kg", points }];
    for (const day of DAYS) {
      const { values } = bucketValues(series, "week", day, weekStart);
      expect(values[0].mean, day).not.toBeNull();
    }
  });

  it("draw the weekly lines on the week's first day", () => {
    const window = { from: "2026-10-01", to: "2026-12-31" };
    const ticks = gridTicks(window, "quarter", createScale(window, 164, 1200), {
      ...FMT,
      weekStart,
    }).filter((t) => !t.major);
    expect(ticks.length).toBeGreaterThan(8);
    for (const tick of ticks) {
      expect(bucketKey(tick.key, "week", weekStart)).toBe(tick.key);
    }
  });
});
