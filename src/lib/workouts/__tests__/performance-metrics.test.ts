import { describe, expect, it } from "vitest";

import {
  mergeWorkoutPerformance,
  missingPerformanceFigures,
  readWorkoutPerformance,
} from "../performance-metrics";

describe("readWorkoutPerformance", () => {
  it("reads the FIT keys and falls back to the Garmin integration's keys", () => {
    const perf = readWorkoutPerformance({
      garminAerobicEffect: 2.8,
      garminAnaerobicEffect: 0.4,
      garminTrainingLoad: 61,
      sweatLossMl: 700,
    });
    expect(perf).toMatchObject({
      aerobicTrainingEffect: 2.8,
      anaerobicTrainingEffect: 0.4,
      trainingLoad: 61,
      sweatLossMl: 700,
      recoveryTimeMin: null,
    });
  });

  it("prefers the figure under its own key", () => {
    expect(
      readWorkoutPerformance({
        aerobicTrainingEffect: 3.1,
        garminAerobicEffect: 2.8,
      })?.aerobicTrainingEffect,
    ).toBe(3.1);
  });

  it("is null for metadata without a plausible figure", () => {
    expect(readWorkoutPerformance(null)).toBeNull();
    expect(readWorkoutPerformance([3])).toBeNull();
    expect(
      readWorkoutPerformance({ aerobicTrainingEffect: 9, sweatLossMl: "1" }),
    ).toBeNull();
  });
});

describe("a WHOOP workout's strain", () => {
  it("is read from the key the WHOOP sync writes", () => {
    const perf = readWorkoutPerformance({
      whoopWorkoutStrain: 12.3,
      percentRecorded: 100,
    });
    expect(perf?.strain).toBe(12.3);
    expect(perf?.trainingLoad).toBeNull();
  });

  it("is refused outside WHOOP's 0–21 scale", () => {
    expect(readWorkoutPerformance({ whoopWorkoutStrain: 21.5 })).toBeNull();
    expect(readWorkoutPerformance({ whoopWorkoutStrain: -1 })).toBeNull();
    expect(readWorkoutPerformance({ whoopWorkoutStrain: "12" })).toBeNull();
  });

  it("keeps a strain of zero, which a still session scores", () => {
    expect(readWorkoutPerformance({ whoopWorkoutStrain: 0 })?.strain).toBe(0);
  });
});

describe("mergeWorkoutPerformance", () => {
  it("fills what the row lacks from its twin and keeps what it has", () => {
    const row = readWorkoutPerformance({ trainingLoad: 61 });
    const twin = readWorkoutPerformance({
      whoopWorkoutStrain: 12.3,
      trainingLoad: 80,
    });
    const merged = mergeWorkoutPerformance(row, twin);
    expect(merged?.trainingLoad).toBe(61);
    expect(merged?.strain).toBe(12.3);
  });

  it("returns the one side there is, or null without either", () => {
    const only = readWorkoutPerformance({ whoopWorkoutStrain: 9 });
    expect(mergeWorkoutPerformance(null, only)).toBe(only);
    expect(mergeWorkoutPerformance(only, null)).toBe(only);
    expect(mergeWorkoutPerformance(null, null)).toBeNull();
  });
});

describe("missingPerformanceFigures", () => {
  it("hands over only what the stored workout does not show yet", () => {
    expect(
      missingPerformanceFigures(
        { garminAerobicEffect: 2.8 },
        { aerobicTrainingEffect: 3, recoveryTimeMin: 900, fitSport: "running" },
      ),
    ).toEqual({ recoveryTimeMin: 900 });
  });

  it("is null when there is nothing to add", () => {
    expect(
      missingPerformanceFigures(
        { recoveryTimeMin: 900 },
        { recoveryTimeMin: 800 },
      ),
    ).toBeNull();
    expect(missingPerformanceFigures(null, { importFormat: "fit" })).toBeNull();
  });
});
