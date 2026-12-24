import { ageInYears } from "@/lib/tz/date-only";
import {
  UNBOUNDED_REACH,
  withinReach,
  type CoachHistoryReach,
} from "./history-reach";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import {
  isExcludedFromModels,
  withoutExcludedData,
  type ModelExclusions,
} from "@/lib/ai/model-exclusions";
import { workoutHrEvidence } from "@/lib/workouts/model-hr-evidence";
import {
  buildSportContext,
  type WorkoutSportContext,
} from "@/lib/workouts/sport-context";
import {
  computeZones,
  parseWhoopZoneDurations,
  type ComputeZonesInput,
  type WorkoutZones,
} from "@/lib/workouts/zones";
import { readRecordedZones } from "@/lib/workouts/recorded-zones";
import {
  shownZones,
  type RecordedHeartRateZones,
} from "@/lib/workouts/shown-zones";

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
  readHrEvidence: typeof workoutHrEvidence;
  computeZones: (input: ComputeZonesInput) => WorkoutZones | null;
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

/**
 * Where Apple's zones begin and end says the maximum heart rate, and with it
 * the age it was estimated from. Kept from models with either, as the
 * server's own HRmax is; the time in each zone is part of the workout.
 */
const hidesHrMax = (exclusions: ModelExclusions) =>
  isExcludedFromModels("pulse", exclusions) ||
  exclusions.tokens.has("anthropometrics");

const withoutZoneBounds = (
  recorded: RecordedHeartRateZones,
): RecordedHeartRateZones => ({
  source: recorded.source,
  zones: recorded.zones.map(({ zone, seconds }) => ({ zone, seconds })),
});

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
      // The one read of a session's heart rate for a model: it knows whether
      // the person keeps their pulse or their age back.
      const { hrSeries, hrMax, exclusions } = await dependencies.readHrEvidence(
        userId,
        row,
        new Date(),
        () =>
          dependencies.ageInYears(
            profile?.dateOfBirth ?? null,
            profile?.timezone ?? DEFAULT_TIMEZONE,
          ),
      );
      const resolved = dependencies.computeZones({
        hrMax,
        series: hrSeries?.points ?? [],
        bucketSec: hrSeries?.bucketSec ?? 0,
        whoopZoneDurations: dependencies.parseWhoopZoneDurations(row.metadata),
      });
      const recorded = readRecordedZones(row.heartRateZones);
      const zones = shownZones(
        recorded && hidesHrMax(exclusions)
          ? withoutZoneBounds(recorded)
          : recorded,
        resolved,
      );
      const sportContext = await dependencies.buildSportContext(
        userId,
        row.sportType,
        profile?.sourcePriorityJson ?? null,
        workoutId,
        reach,
      );

      const evidence = dependencies.buildEvidence({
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
      return withoutExcludedData(evidence, exclusions).value ?? null;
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
  readHrEvidence: workoutHrEvidence,
  computeZones,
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
