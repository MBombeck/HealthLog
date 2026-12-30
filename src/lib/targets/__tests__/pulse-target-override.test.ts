import { describe, expect, it } from "vitest";

import { getEffectiveRange } from "@/lib/analytics/effective-range";
import { buildVitalTargets } from "../vitals-builder";

const NOW = new Date("2026-07-21T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

const base = {
  recentMeasurements: [],
  stepDays: [],
  restingPulseProxy: [],
  latestByType: {},
  average30ByType: {},
  heightCm: 178,
  age: 40,
  gender: "MALE",
  timezone: "UTC",
  now: NOW,
  weightTargetOverride: null,
} as unknown as Parameters<typeof buildVitalTargets>[0];

// Two resting readings: 56 bpm today, 58 yesterday.
const resting = [
  {
    type: "RESTING_HEART_RATE",
    value: 58,
    measuredAt: new Date(NOW.getTime() - DAY),
  },
  { type: "RESTING_HEART_RATE", value: 56, measuredAt: NOW },
] as unknown as Parameters<typeof buildVitalTargets>[0]["recentMeasurements"];

const PROFILE_40 = {
  heightCm: 178,
  dateOfBirth: new Date("1986-03-01T12:00:00.000Z"),
  gender: "MALE",
  timezone: "UTC",
};

function pulseCard(input: Parameters<typeof buildVitalTargets>[0]) {
  return buildVitalTargets(input).targets.find((t) => t.type === "PULSE");
}

describe("resting-pulse target: the user's own band", () => {
  it("reads the normal adult range when none is set, and calls nothing in it low", () => {
    const card = pulseCard({ ...base, recentMeasurements: resting });
    expect(card?.source).toBe("AHA 2024");
    expect(card?.range).toEqual({ min: 60, max: 100 });
    expect(card?.unremarkableMin).toBe(40);
    expect(card?.classification?.category).toBe("Normal");
  });

  it("replaces the band, the classification and the source when one is set", () => {
    const own = getEffectiveRange("PULSE", PROFILE_40, {
      PULSE: { min: 50, max: 65 },
    }).range;
    const card = pulseCard({
      ...base,
      recentMeasurements: resting,
      pulseTargetOverride: own,
    });
    expect(card?.range).toEqual({ min: 50, max: 65 });
    expect(card?.source).toBe("Custom");
    expect(card?.classification?.category).toBe("On target");
    expect(card?.daysInRange7d).toBe(2);
  });
});
