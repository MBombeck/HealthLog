import { describe, expect, it } from "vitest";

import { PERIOD_END_KEY, PERIOD_START_KEY } from "@/lib/charts/range-grain";
import type { DateKey } from "@/lib/day/contract";

import { chartPointDoorDays } from "../chart-day";

const noon = (day: string) => Date.parse(`${day}T12:00:00.000Z`);
const midnight = (day: string) => Date.parse(`${day}T00:00:00.000Z`);

describe("chartPointDoorDays", () => {
  it("opens a daily point's own day", () => {
    expect(
      chartPointDoorDays(
        [{ timestamp: noon("2026-11-20") }, { timestamp: noon("2026-11-21") }],
        [],
      ),
    ).toEqual(["2026-11-20", "2026-11-21"]);
  });

  it("opens the newest day with a reading inside a week point", () => {
    const week = (start: string, end: string) => ({
      timestamp: midnight(start),
      [PERIOD_START_KEY]: midnight(start),
      [PERIOD_END_KEY]: midnight(end),
    });
    const days = [
      "2026-11-17",
      "2026-11-19",
      "2026-11-24",
      "2026-11-03",
    ] as DateKey[];
    expect(
      chartPointDoorDays(
        [
          week("2026-11-09", "2026-11-15"),
          week("2026-11-16", "2026-11-22"),
          week("2026-11-23", "2026-11-25"),
        ],
        days,
      ),
    ).toEqual([null, "2026-11-19", "2026-11-24"]);
  });
});
