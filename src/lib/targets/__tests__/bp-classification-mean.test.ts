import { describe, expect, it } from "vitest";

import { buildVitalTargets } from "../vitals-builder";

const NOW = new Date("2026-07-21T12:00:00.000Z");

const base = {
  recentMeasurements: [],
  stepDays: [],
  restingPulseProxy: [],
  latestByType: {},
  average30ByType: {},
  heightCm: 178,
  age: 40,
  gender: null,
  timezone: "UTC",
  now: NOW,
  weightTargetOverride: null,
} as unknown as Parameters<typeof buildVitalTargets>[0];

function bpCard(input: Partial<Parameters<typeof buildVitalTargets>[0]>) {
  return buildVitalTargets({ ...base, ...input }).targets.find(
    (target) => target.type === "BLOOD_PRESSURE",
  );
}

describe("blood-pressure category: the mean of the series, never one reading", () => {
  it("grades the 30-day mean when the last reading is a high outlier", () => {
    const card = bpCard({
      latestByType: { BLOOD_PRESSURE_SYS: 165, BLOOD_PRESSURE_DIA: 95 },
      average30ByType: { BLOOD_PRESSURE_SYS: 118, BLOOD_PRESSURE_DIA: 76 },
    });
    expect(card?.classification?.category).toBe("Optimal");
  });

  it("grades a high mean even when the last reading is low", () => {
    const card = bpCard({
      latestByType: { BLOOD_PRESSURE_SYS: 112, BLOOD_PRESSURE_DIA: 72 },
      average30ByType: { BLOOD_PRESSURE_SYS: 152, BLOOD_PRESSURE_DIA: 92 },
    });
    expect(card?.classification?.category).toBe("Hypertension Grade 1");
  });

  it("names no category when the window holds no pair to average", () => {
    const card = bpCard({
      latestByType: { BLOOD_PRESSURE_SYS: 165, BLOOD_PRESSURE_DIA: 95 },
      average30ByType: { BLOOD_PRESSURE_SYS: 130 },
    });
    expect(card?.classification).toBeNull();
  });
});
