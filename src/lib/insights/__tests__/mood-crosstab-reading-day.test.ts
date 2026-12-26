/**
 * The crosstab's metric day is the day the day view files a reading under:
 * a raw reading's own zone when it has one, and the SQL fold's day for a
 * pre-aggregated row (`reading-zone.ts`).
 */
import { describe, expect, it } from "vitest";

import { metricDayMap } from "../mood-crosstab";

const TZ = "Europe/Berlin";

describe("metricDayMap", () => {
  it("files a raw reading on its own zone's day", () => {
    // 22:30 UTC on 1 June is 18:30 in New York and 00:30 on 2 June in Berlin.
    const map = metricDayMap(
      [
        {
          type: "RECOVERY_SCORE",
          value: 70,
          measuredAt: new Date("2026-06-01T22:30:00Z"),
          timeZone: "America/New_York",
        },
      ],
      "RECOVERY_SCORE",
      null,
      TZ,
    );
    expect([...map.keys()]).toEqual(["2026-06-01"]);
  });

  it("keeps the day a folded row carries rather than re-keying its first reading", () => {
    // Two folded days whose first readings fall on one Berlin day must stay
    // two days: they were cut in the readings' own zone.
    const map = metricDayMap(
      [
        {
          type: "RECOVERY_SCORE",
          value: 60,
          count: 1,
          day: "2026-06-01",
          measuredAt: new Date("2026-06-01T22:30:00Z"),
        },
        {
          type: "RECOVERY_SCORE",
          value: 80,
          count: 1,
          day: "2026-06-02",
          measuredAt: new Date("2026-06-02T06:00:00Z"),
        },
      ],
      "RECOVERY_SCORE",
      null,
      TZ,
    );
    expect(Object.fromEntries(map)).toEqual({
      "2026-06-01": 60,
      "2026-06-02": 80,
    });
  });

  it("reads a reading without a zone in the profile zone", () => {
    const map = metricDayMap(
      [
        {
          type: "RECOVERY_SCORE",
          value: 70,
          measuredAt: new Date("2026-06-01T22:30:00Z"),
        },
      ],
      "RECOVERY_SCORE",
      null,
      TZ,
    );
    expect([...map.keys()]).toEqual(["2026-06-02"]);
  });
});
