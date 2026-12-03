/**
 * The chronicle's extreme rule: a run of extremes of one type and direction
 * keeps one line, at its peak, and everything else passes unchanged.
 */
import { describe, expect, it } from "vitest";

import { shiftDateKey } from "@/lib/tz/format";

import {
  EXTREME_MIN_SPAN_DAYS,
  extremeRunPeaks,
  extremesInSeries,
  type DatedNotable,
} from "../notable";

function low(date: string, type = "WEIGHT"): DatedNotable {
  return {
    date,
    kind: "extremeLow",
    type: type as DatedNotable["type"],
    params: { since: "2024-01-01", value: 80 },
  };
}

describe("extremeRunPeaks", () => {
  it("keeps one line for a value that keeps falling, on its lowest day", () => {
    // Flat for a year, then a slow fall: every day of the fall is a new low.
    const days: Array<[string, number]> = [];
    for (let i = 0; i < 365; i += 1)
      days.push([shiftDateKey("2025-01-01", i), 90]);
    for (let i = 0; i < 40; i += 1) {
      days.push([shiftDateKey("2026-01-01", i), 89 - i * 0.1]);
    }
    const all = extremesInSeries("WEIGHT", days, "2026-01-01");
    expect(all.length).toBe(40);
    const kept = extremeRunPeaks(all);
    expect(kept).toHaveLength(1);
    expect(kept[0]!.date).toBe(shiftDateKey("2026-01-01", 39));
    expect(kept[0]!.params).toEqual(all[all.length - 1]!.params);
  });

  it("keeps two lines when the runs lie a full span apart", () => {
    const later = shiftDateKey("2026-01-01", EXTREME_MIN_SPAN_DAYS);
    expect(
      extremeRunPeaks([low("2026-01-01"), low(later)]).map((n) => n.date),
    ).toEqual(["2026-01-01", later]);
    const closer = shiftDateKey("2026-01-01", EXTREME_MIN_SPAN_DAYS - 1);
    expect(
      extremeRunPeaks([low("2026-01-01"), low(closer)]).map((n) => n.date),
    ).toEqual([closer]);
  });

  it("chains a run through each next extreme, not from its first day", () => {
    const days = [0, 60, 120, 180].map((d) => shiftDateKey("2026-01-01", d));
    expect(extremeRunPeaks(days.map((d) => low(d))).map((n) => n.date)).toEqual(
      [days[3]],
    );
  });

  it("keeps types and directions apart", () => {
    const high: DatedNotable = { ...low("2026-01-03"), kind: "extremeHigh" };
    const kept = extremeRunPeaks([
      low("2026-01-01"),
      low("2026-01-02", "BLOOD_PRESSURE_SYS"),
      high,
      low("2026-01-04"),
    ]);
    expect(kept.map((n) => `${n.date}:${n.type}:${n.kind}`)).toEqual([
      "2026-01-02:BLOOD_PRESSURE_SYS:extremeLow",
      "2026-01-03:WEIGHT:extremeHigh",
      "2026-01-04:WEIGHT:extremeLow",
    ]);
  });

  it("passes first values and gaps through untouched", () => {
    const first: DatedNotable = {
      date: "2026-01-01",
      kind: "firstValue",
      type: "WEIGHT",
      params: { type: "WEIGHT" },
    };
    const gap: DatedNotable = {
      date: "2026-01-02",
      kind: "gap",
      type: "WEIGHT",
      params: { days: 20 },
    };
    expect(
      extremeRunPeaks([first, gap, { ...first, date: "2026-01-05" }]),
    ).toHaveLength(3);
  });
});
