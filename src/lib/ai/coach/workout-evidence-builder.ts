import { ageInYears } from "@/lib/tz/date-only";
import {
  UNBOUNDED_REACH,
  withinReach,
  type CoachHistoryReach,
} from "./history-reach";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import {
  buildWorkoutHrSeries,
  type WorkoutHrSeries,
  type WorkoutHrSeriesInput,
} from "@/lib/workouts/hr-series";
import {
  buildSportContext,
  type WorkoutSportContext,
} from "@/lib/workouts/sport-context";
import {
  computeZones,
  resolveHrMax,
  parseWhoopZoneDurations,
  type ComputeZonesInput,
  type WorkoutZones,
} from "@/lib/workouts/zones";
import { readRecordedZones } from "@/lib/workouts/recorded-zones";
import { shownZones } from "@/lib/workouts/shown-zones";
import { loadMeasuredHrMax } from "@/lib/workouts/measured-hr-max";

import {
  buildWorkoutEvidence,
  type WorkoutEvidenceInput,
} from "./workout-evidence";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { resolveUnitPreference } from "@/lib/measurements/display-transform";

interface WorkoutEvidenceRow {
  sportType: string;
  source: string;
  startedAt: Date;
  endedAt: Date;
  durationSec: number;
  totalEnergyKcal: number | null;
  totalDistanceM: number | null;
  avgHeartRate: number | null;
  maxHeartRate: number | null;
  minHeartRate: number | null;
  stepCount: number | null;
  elevationM: number | null;
  pauseDurationSec: number | null;
  metadata: unknown;
  heartRateZones?: unknown;
  samples: { samples: unknown } | null;
}

interface WorkoutEvidenceProfile {
  sourcePriorityJson: unknown;
  dateOfBirth: Date | null;
  timezone: string | null;
  unitPreference: string | null;
}

interface WorkoutEvidenceDependencies {
  findWorkout: (
    userId: string,
    workoutId: string,
  ) => Promise<WorkoutEvidenceRow | null>;
  findProfile: (userId: string) => Promise<WorkoutEvidenceProfile | null>;
  buildHrSeries: (
    input: WorkoutHrSeriesInput,
  ) => Promise<WorkoutHrSeries | null>;
  computeZones: (input: ComputeZonesInput) => WorkoutZones | null;
  findMeasuredHrMax: (userId: string) => Promise<number | null>;
  resolveHrMax: (
    age: number | null,
    measuredHrMax: number | null,
  ) => number | null;
  ageInYears: (dateOfBirth: Date | null, timezone: string) => number | null;
  parseWhoopZoneDurations: (metadata: unknown) => number[] | null;
  buildSportContext: (
    userId: string,
    sportType: string,
    sourcePriorityJson: unknown,
    excludeWorkoutId?: string,
    reach?: CoachHistoryReach,
  ) => Promise<WorkoutSportContext | null>;
  buildEvidence: (input: WorkoutEvidenceInput) => Record<string, unknown>;
  onSkipped: () => void;
}

export function createWorkoutEvidenceBuilder(
  dependencies: WorkoutEvidenceDependencies,
): (
  userId: string,
  workoutId: string,
  /**
   * The Coach's lookback limit. A workout older than it is not read, and the
   * sport comparison (its own 180 days) is left out under a shorter limit
   * (`buildSportContext`).
   */
  reach?: CoachHistoryReach,
) => Promise<Record<string, unknown> | null> {
  return async (userId, workoutId, reach = UNBOUNDED_REACH) => {
    try {
      const row = await dependencies.findWorkout(userId, workoutId);
      if (!row) return null;
      if (!withinReach(row.startedAt, reach)) return null;

      const profile = await dependencies.findProfile(userId);
      const hrSeries = await dependencies.buildHrSeries({
        userId,
        startedAt: row.startedAt,
        endedAt: row.endedAt,
        durationSec: row.durationSec,
        storedSamples: row.samples?.samples ?? null,
      });
      const resolved = dependencies.computeZones({
        hrMax: dependencies.resolveHrMax(
          dependencies.ageInYears(
            profile?.dateOfBirth ?? null,
            profile?.timezone ?? DEFAULT_TIMEZONE,
          ),
          await dependencies.findMeasuredHrMax(userId),
        ),
        series: hrSeries?.points ?? [],
        bucketSec: hrSeries?.bucketSec ?? 0,
        whoopZoneDurations: dependencies.parseWhoopZoneDurations(row.metadata),
      });
      const zones = shownZones(readRecordedZones(row.heartRateZones), resolved);
      const sportContext = await dependencies.buildSportContext(
        userId,
        row.sportType,
        profile?.sourcePriorityJson ?? null,
        workoutId,
        reach,
      );

      return dependencies.buildEvidence({
        sportType: row.sportType,
        source: row.source,
        startedAt: row.startedAt,
        timezone: profile?.timezone ?? DEFAULT_TIMEZONE,
        durationSec: row.durationSec,
        totalEnergyKcal: row.totalEnergyKcal,
        totalDistanceM: row.totalDistanceM,
        avgHeartRate: row.avgHeartRate,
        maxHeartRate: row.maxHeartRate,
        minHeartRate: row.minHeartRate,
        stepCount: row.stepCount,
        elevationM: row.elevationM,
        pauseDurationSec: row.pauseDurationSec,
        zones,
        hrPoints: hrSeries?.points ?? [],
        sportContext,
        unitPreference: resolveUnitPreference(profile?.unitPreference),
      });
    } catch {
      dependencies.onSkipped();
      return null;
    }
  };
}

export const buildWorkoutEvidenceSection = createWorkoutEvidenceBuilder({
  findWorkout: async (userId, workoutId) =>
    prisma.workout.findFirst({
      where: { id: workoutId, userId },
      select: {
        sportType: true,
        source: true,
        startedAt: true,
        endedAt: true,
        durationSec: true,
        totalEnergyKcal: true,
        totalDistanceM: true,
        avgHeartRate: true,
        maxHeartRate: true,
        minHeartRate: true,
        stepCount: true,
        elevationM: true,
        pauseDurationSec: true,
        metadata: true,
        heartRateZones: true,
        samples: { select: { samples: true } },
      },
    }),
  findProfile: async (userId) =>
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        sourcePriorityJson: true,
        dateOfBirth: true,
        timezone: true,
        unitPreference: true,
      },
    }),
  buildHrSeries: buildWorkoutHrSeries,
  computeZones,
  findMeasuredHrMax: loadMeasuredHrMax,
  resolveHrMax,
  ageInYears,
  parseWhoopZoneDurations,
  buildSportContext,
  buildEvidence: buildWorkoutEvidence,
  onSkipped: () => {
    annotate({
      action: { name: "coach.workout.evidence_skipped" },
      meta: { reason: "read_or_guard_failed" },
    });
  },
});
