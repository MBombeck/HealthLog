import { describe, expect, it, vi } from "vitest";

import { modelExclusionsFor } from "@/lib/ai/model-exclusions";

import { createWorkoutEvidenceBuilder } from "../workout-evidence-builder";
import type { WorkoutEvidenceInput } from "../workout-evidence";

describe("workout evidence builder", () => {
  it("keeps tenancy and derived evidence dependencies explicit", async () => {
    const startedAt = new Date("2026-07-01T06:00:00Z");
    const endedAt = new Date("2026-07-01T06:40:00Z");
    const findWorkout = vi.fn(async () => ({
      sportType: "running",
      source: "APPLE_HEALTH",
      startedAt,
      endedAt,
      durationSec: 2400,
      totalEnergyKcal: 410,
      totalDistanceM: 7200,
      avgHeartRate: 148,
      maxHeartRate: 171,
      minHeartRate: 96,
      stepCount: 6800,
      elevationM: 62,
      pauseDurationSec: 0,
      metadata: { zones: true },
      samples: { samples: [{ tSec: 0, mean: 120 }] },
    }));
    const findProfile = vi.fn(async () => ({
      sourcePriorityJson: { workouts: ["APPLE_HEALTH"] },
      dateOfBirth: new Date("1990-01-01T00:00:00Z"),
      timezone: "Europe/London",
      unitPreference: "imperial",
    }));
    const readHrEvidence = vi.fn(async () => ({
      hrSeries: {
        source: "workout_series" as const,
        points: [{ tSec: 0, mean: 120, min: 110, max: 130 }],
        bucketSec: 60,
        envelope: false,
      },
      hrMax: 185,
      exclusions: modelExclusionsFor(["steps"]),
    }));
    const computeZones = vi.fn(() => ({
      model: "tanaka" as const,
      hrMax: 185,
      zones: [{ zone: 3, lowBpm: 130, highBpm: 148, seconds: 900 }],
    }));
    const buildSportContext = vi.fn(async () => ({
      count: 4,
      avgDurationSec: 2100,
      avgDistanceM: 6400,
      avgAvgHr: 151,
    }));
    const buildEvidence = vi.fn((input: WorkoutEvidenceInput) => ({
      ...input,
    }));
    const onSkipped = vi.fn();
    const buildWorkoutEvidenceSection = createWorkoutEvidenceBuilder({
      findWorkout,
      findProfile,
      readHrEvidence,
      computeZones,
      ageInYears: vi.fn(() => 36),
      parseWhoopZoneDurations: vi.fn(() => [0, 0, 900, 0, 0]),
      buildSportContext,
      buildEvidence,
      onSkipped,
    });

    const result = await buildWorkoutEvidenceSection("u1", "w1");

    expect(findWorkout).toHaveBeenCalledWith("u1", "w1");
    expect(readHrEvidence).toHaveBeenCalledWith(
      "u1",
      expect.objectContaining({
        startedAt,
        endedAt,
        durationSec: 2400,
        samples: { samples: [{ tSec: 0, mean: 120 }] },
      }),
      expect.any(Date),
      expect.any(Function),
    );
    expect(computeZones).toHaveBeenCalledWith(
      expect.objectContaining({ hrMax: 185 }),
    );
    // No limit passed: the builder hands the unlimited reach on, and
    // `buildSportContext` decides whether its 180 days fit.
    expect(buildSportContext).toHaveBeenCalledWith(
      "u1",
      "running",
      { workouts: ["APPLE_HEALTH"] },
      "w1",
      { window: "allTime", days: null },
    );
    expect(buildEvidence).toHaveBeenCalledWith(
      expect.objectContaining({
        sportType: "running",
        timezone: "Europe/London",
        // The reader's unit choice reaches the projection, which states every
        // length in it.
        unitPreference: "imperial",
        zones: {
          model: "tanaka",
          hrMax: 185,
          zones: [{ zone: 3, lowBpm: 130, highBpm: 148, seconds: 900 }],
        },
        hrPoints: [{ tSec: 0, mean: 120, min: 110, max: 130 }],
        sportContext: {
          count: 4,
          avgDurationSec: 2100,
          avgDistanceM: 6400,
          avgAvgHr: 151,
        },
      }),
    );
    expect(result).toEqual(expect.objectContaining({ sportType: "running" }));
    // Steps are deselected: the session's own count stays out as well.
    expect(result).not.toHaveProperty("stepCount");
    expect(onSkipped).not.toHaveBeenCalled();
  });

  it("keeps the bounds of Apple's zones with the pulse or the age behind them", async () => {
    const zones = [
      { zone: 1, highBpm: 136.8, seconds: 310 },
      { zone: 2, lowBpm: 136.8, highBpm: 158.4, seconds: 820 },
      { zone: 3, lowBpm: 158.4, seconds: 120 },
    ];
    const evidenceWithout = async (tokens: string[]) => {
      const buildEvidence = vi.fn((input: WorkoutEvidenceInput) => ({
        ...input,
      }));
      await createWorkoutEvidenceBuilder({
        findWorkout: vi.fn(async () => ({
          sportType: "running",
          source: "APPLE_HEALTH",
          startedAt: new Date("2026-07-01T06:00:00Z"),
          endedAt: new Date("2026-07-01T06:40:00Z"),
          durationSec: 2400,
          totalEnergyKcal: null,
          totalDistanceM: null,
          avgHeartRate: null,
          maxHeartRate: null,
          minHeartRate: null,
          stepCount: null,
          elevationM: null,
          pauseDurationSec: null,
          metadata: null,
          heartRateZones: { source: "system", zones },
          samples: null,
        })),
        findProfile: vi.fn(async () => null),
        readHrEvidence: vi.fn(async () => ({
          hrSeries: null,
          hrMax: null,
          exclusions: modelExclusionsFor(tokens),
        })),
        computeZones: vi.fn(() => null),
        ageInYears: vi.fn(() => null),
        parseWhoopZoneDurations: vi.fn(() => null),
        buildSportContext: vi.fn(async () => null),
        buildEvidence,
        onSkipped: vi.fn(),
      })("u1", "w1");
      return buildEvidence.mock.calls[0]![0].zones!.zones;
    };
    expect((await evidenceWithout(["steps"]))[1]).toEqual({
      zone: 2,
      lowBpm: 136.8,
      highBpm: 158.4,
      seconds: 820,
    });
    for (const token of ["pulse", "anthropometrics"]) {
      expect(await evidenceWithout([token])).toEqual(
        zones.map(({ zone, seconds }) => ({
          zone,
          lowBpm: null,
          highBpm: null,
          seconds,
        })),
      );
    }
  });

  it("fails open through the injected skip observer", async () => {
    const onSkipped = vi.fn();
    const buildWorkoutEvidenceSection = createWorkoutEvidenceBuilder({
      findWorkout: vi.fn(async () => {
        throw new Error("read failed");
      }),
      findProfile: vi.fn(),
      readHrEvidence: vi.fn(),
      computeZones: vi.fn(),
      ageInYears: vi.fn(),
      parseWhoopZoneDurations: vi.fn(),
      buildSportContext: vi.fn(),
      buildEvidence: vi.fn(),
      onSkipped,
    });

    await expect(buildWorkoutEvidenceSection("u1", "w1")).resolves.toBeNull();
    expect(onSkipped).toHaveBeenCalledTimes(1);
  });
});
