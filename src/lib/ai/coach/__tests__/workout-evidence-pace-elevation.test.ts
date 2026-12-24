/**
 * The Coach's workout evidence carries the average pace and the elevation
 * gain the workout page's stats card shows, in the reader's units, through
 * the real builder and the real projection.
 */
import { describe, expect, it, vi } from "vitest";

import { NO_MODEL_EXCLUSIONS } from "@/lib/ai/model-exclusions";

import { createWorkoutEvidenceBuilder } from "../workout-evidence-builder";
import { buildWorkoutEvidence } from "../workout-evidence";
import { formatPace } from "@/components/insights/workout-detail/format";

interface RowOverrides {
  sportType?: string;
  durationSec?: number;
  totalDistanceM?: number | null;
  elevationM?: number | null;
}

function builderFor(unitPreference: string, row: RowOverrides = {}) {
  const startedAt = new Date("2026-12-09T18:00:00Z");
  const durationSec = row.durationSec ?? 1800;
  return createWorkoutEvidenceBuilder({
    findWorkout: vi.fn(async () => ({
      sportType: row.sportType ?? "running",
      source: "APPLE_HEALTH",
      startedAt,
      endedAt: new Date(startedAt.getTime() + durationSec * 1000),
      durationSec,
      totalEnergyKcal: 380,
      totalDistanceM:
        row.totalDistanceM === undefined ? 5000 : row.totalDistanceM,
      avgHeartRate: 150,
      maxHeartRate: 172,
      minHeartRate: 98,
      stepCount: 5200,
      elevationM: row.elevationM === undefined ? 62 : row.elevationM,
      pauseDurationSec: 0,
      metadata: null,
      samples: null,
    })),
    findProfile: vi.fn(async () => ({
      sourcePriorityJson: null,
      dateOfBirth: null,
      timezone: "America/Chicago",
      unitPreference,
    })),
    readHrEvidence: vi.fn(async () => ({
      hrSeries: null,
      hrMax: null,
      exclusions: NO_MODEL_EXCLUSIONS,
    })),
    computeZones: vi.fn(() => null),
    ageInYears: vi.fn(() => null),
    parseWhoopZoneDurations: vi.fn(() => null),
    buildSportContext: vi.fn(async () => null),
    buildEvidence: buildWorkoutEvidence,
    onSkipped: () => {
      throw new Error("evidence skipped");
    },
  });
}

function cardPace(
  evidence: Record<string, unknown> | null,
): string | undefined {
  const pace = evidence?.avgPace as
    { minutes: number; seconds: number; unit: string } | null | undefined;
  if (!pace) return undefined;
  return `${pace.minutes}:${String(pace.seconds).padStart(2, "0")} ${pace.unit}`;
}

describe("Coach workout evidence: pace and elevation gain", () => {
  it("states an imperial run's pace per mile and its climb in feet", async () => {
    const evidence = await builderFor("imperial")("u1", "w1");

    expect(evidence?.avgPace).toEqual({
      minutes: 9,
      seconds: 39,
      unit: "min/mi",
    });
    expect(evidence?.elevationGain).toEqual({ value: 203.4, unit: "ft" });
    // The same reading the stats card renders.
    expect(cardPace(evidence)).toBe(formatPace(1800, 5000, "imperial"));
    expect(evidence).not.toHaveProperty("elevation");
  });

  it("states a metric run's pace per kilometre and its climb in metres", async () => {
    const evidence = await builderFor("metric")("u1", "w1");

    expect(evidence?.avgPace).toEqual({
      minutes: 6,
      seconds: 0,
      unit: "min/km",
    });
    expect(evidence?.elevationGain).toEqual({ value: 62, unit: "m" });
    expect(cardPace(evidence)).toBe(formatPace(1800, 5000, "metric"));
  });

  it("gives a ride the pace the card shows for it", async () => {
    const evidence = await builderFor("imperial", {
      sportType: "cycling",
      durationSec: 3600,
      totalDistanceM: 30000,
    })("u1", "w1");

    expect(cardPace(evidence)).toBe(formatPace(3600, 30000, "imperial"));
  });

  it("says null where the card shows no pace and no climb", async () => {
    const strength = await builderFor("imperial", {
      sportType: "strength",
      totalDistanceM: null,
      elevationM: null,
    })("u1", "w1");
    expect(strength?.avgPace).toBeNull();
    expect(strength?.elevationGain).toBeNull();

    const noDistance = await builderFor("metric", {
      totalDistanceM: null,
    })("u1", "w1");
    expect(noDistance?.avgPace).toBeNull();

    const tooShort = await builderFor("metric", {
      totalDistanceM: 80,
    })("u1", "w1");
    expect(tooShort?.avgPace).toBeNull();
  });
});
