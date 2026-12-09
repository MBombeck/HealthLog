/**
 * A workout without a heart-rate series counts by its rated effort, on the
 * TRIMP scale, the logged rating before the watch's estimate.
 */
import { describe, expect, it } from "vitest";

import { effortForWorkout, effortTrimp } from "../strain-effort";
import { banisterTrimp } from "../strain-score";

describe("effort as a training impulse", () => {
  it("matches Banister's impulse of a session held at that share of reserve", () => {
    // A steady hour at 60 % of heart-rate reserve, as a series.
    const hrRest = 60;
    const hrMax = 180;
    const hr = hrRest + 0.6 * (hrMax - hrRest);
    const series = Array.from({ length: 61 }, (_, i) => ({
      t: new Date(Date.UTC(2026, 11, 9, 8, i)).toISOString(),
      hr,
    }));
    const fromSeries = banisterTrimp(series, hrRest, hrMax, "MALE");
    expect(effortTrimp(6, 60, "MALE")).toBeCloseTo(fromSeries, 6);
  });

  it("rates nothing without an effort or minutes", () => {
    expect(effortTrimp(0, 60, "FEMALE")).toBe(0);
    expect(effortTrimp(5, 0, null)).toBe(0);
  });

  it("takes the logged rating over the estimate, within the workout's span", () => {
    const workout = {
      startedAt: new Date("2026-12-09T08:00:00Z"),
      durationSec: 3600,
    };
    const at = (iso: string) => new Date(iso);
    expect(
      effortForWorkout(
        [
          {
            type: "ESTIMATED_WORKOUT_EFFORT_SCORE",
            value: 5,
            measuredAt: at("2026-12-09T09:00:00Z"),
          },
          {
            type: "WORKOUT_EFFORT_SCORE",
            value: 7,
            measuredAt: at("2026-12-09T09:03:00Z"),
          },
        ],
        workout,
      ),
    ).toBe(7);
    expect(
      effortForWorkout(
        [
          {
            type: "WORKOUT_EFFORT_SCORE",
            value: 7,
            measuredAt: at("2026-12-09T11:00:00Z"),
          },
        ],
        workout,
      ),
    ).toBeNull();
  });
});
