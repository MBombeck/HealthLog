/**
 * The first pass of the workout batch ingest (`POST /api/workouts/batch`):
 * what the ingest answers per entry, and the row, track and series each
 * accepted entry becomes.
 */
import { Prisma, type MeasurementSource } from "@/generated/prisma/client";
import { EXTERNAL_SOURCE } from "@/lib/measurements/external-source";
import {
  hkActivityTypeIdentifier,
  resolveHkWorkoutSportType,
} from "@/lib/measurements/hk-workout-activity-type-map";
import type { CreateBatchWorkoutInput } from "@/lib/validations/workout";
import {
  classifyExternalId,
  UNSTABLE_EXTERNAL_ID_REASON,
  type UnstableExternalIdShape,
} from "@/lib/validations/external-id";
import { routeClimbM } from "@/lib/workouts/route-climb";
import type { OmittedParts } from "@/lib/workouts/batch-ingest-parse";
import type { WorkoutPart } from "@/lib/workouts/omit-invalid-parts";

export type WorkoutEntry = CreateBatchWorkoutInput["workouts"][number];

/**
 * Per-entry outcome the iOS client uses to advance its sync cursor.
 * `inserted`, `duplicate` and `enriched` all indicate the row landed (or
 * was already present); the client can checkpoint past them identically.
 * `enriched` additionally says the entry's heart-rate series, GPS track or
 * Apple zones (or several) were attached to a stored workout that had none,
 * which is what lets a history sweep count its own progress. `skipped`
 * covers entries the server refused: an unusable external id, or a workout
 * the person deleted in HealthLog.
 * `updated` says a hand-entered workout (`manual:` id, source MANUAL) was
 * sent again with different values and the stored row now carries them.
 */
export type EntryStatus =
  "inserted" | "duplicate" | "enriched" | "updated" | "skipped";

export interface EntryResult {
  index: number;
  status: EntryStatus;
  /**
   * Why a `skipped` entry was refused. Beside any other status, why a part of
   * a settled workout was left out; `omitted` then names every such part.
   */
  reason?: string;
  /**
   * Only on a refused entry (`skipped`, `unwritable`): whether a workout is
   * stored under its id, so that only the part or edit sent now is missing.
   */
  workoutStored?: boolean;
  omitted?: WorkoutPart[];
}

/** An accepted entry, ready for the duplicate probe and the write. */
export type PreparedWorkout = {
  index: number;
  row: Prisma.WorkoutCreateManyInput;
  route: {
    geometry: unknown;
    sampleTimestamps: unknown;
  } | null;
  /** Route-independent per-workout HR series. NULL when the entry
   *  ships no `samples` array. Persisted to the `WorkoutSamples`
   *  child by FK after the workout row lands. */
  samples: {
    samples: unknown;
    sampleCount: number;
  } | null;
  /** Composite-key probe for the pre-flight findMany. NULL when
   *  the entry has no externalId — those rows always pass through
   *  as "inserted" because the NULL-distinct unique index can never
   *  collide them. */
  dedupKey: { source: string; externalId: string } | null;
  /** The parts the entry was sent with that could not be read. */
  omitted: readonly WorkoutPart[];
};

/**
 * Pre-flight duplicate detection needs per-entry status. The composite
 * unique index is `(userId, source, externalId)` — entries without an
 * `externalId` cannot collide on the key (NULL-distinct semantics), so they
 * always insert as new rows.
 */
export function prepareWorkouts(args: {
  userId: string;
  scoped: boolean;
  keepRoutes: boolean;
  workouts: WorkoutEntry[];
  /** The parts the parse left out, by the index of their entry. */
  omittedParts?: OmittedParts;
  /**
   * The source a server-side importer writes under (the FIT import's
   * `IMPORT`, the Garmin activity file's `GARMIN`). Never set from a request
   * body: the client routes leave it out, and the entry's own `source`
   * applies.
   */
  sourceOverride?: MeasurementSource;
}): {
  prepared: PreparedWorkout[];
  results: EntryResult[];
  unstableShapes: UnstableExternalIdShape[];
} {
  const { userId, scoped, keepRoutes, workouts } = args;
  const sourceOf = (w: WorkoutEntry): MeasurementSource =>
    args.sourceOverride ?? (scoped ? EXTERNAL_SOURCE : w.source);
  const results: EntryResult[] = new Array(workouts.length);
  const unstableShapes: UnstableExternalIdShape[] = [];
  const prepared: PreparedWorkout[] = workouts.flatMap((w, index) => {
    // The `(userId, source, externalId)` dedup key is only idempotent
    // while the id is STABLE across client launches. An id that rotates
    // per process (an object description carrying a memory address)
    // never matches its own earlier row, so every re-sync mints another
    // workout. Refused per entry — one bad row must not stop the rest of
    // the batch landing.
    const unstable =
      w.externalId === undefined ? null : classifyExternalId(w.externalId);
    if (unstable) {
      unstableShapes.push(unstable);
      results[index] = {
        index,
        status: "skipped",
        reason: UNSTABLE_EXTERNAL_ID_REASON,
      };
      return [];
    }

    const omitted = args.omittedParts?.get(index) ?? [];
    return [
      { ...preparedFor(userId, sourceOf(w), keepRoutes, w, index), omitted },
    ];
  });
  return { prepared, results, unstableShapes };
}

function preparedFor(
  userId: string,
  source: MeasurementSource,
  keepRoutes: boolean,
  w: WorkoutEntry,
  index: number,
): Omit<PreparedWorkout, "omitted"> {
  const durationSec = Math.max(
    0,
    Math.round((w.endedAt.getTime() - w.startedAt.getTime()) / 1000),
  );
  const route =
    w.route && keepRoutes
      ? {
          geometry: w.route.geometry as unknown,
          sampleTimestamps: (w.route.sampleTimestamps ?? null) as unknown,
        }
      : null;
  const samples = w.samples
    ? {
        samples: w.samples as unknown,
        sampleCount: w.samples.length,
      }
    : null;
  // A HealthKit type the server knows decides the sport; the sender's own fold
  // is only read without one. The type is kept as an export keeps it.
  const activityType =
    w.healthKitActivityType === undefined
      ? null
      : hkActivityTypeIdentifier(w.healthKitActivityType);
  const metadata = activityType ? { ...w.metadata, activityType } : w.metadata;
  const row: Prisma.WorkoutCreateManyInput = {
    userId,
    sportType: activityType
      ? resolveHkWorkoutSportType(activityType).sportType
      : w.sportType,
    startedAt: w.startedAt,
    endedAt: w.endedAt,
    durationSec,
    totalEnergyKcal: w.totalEnergyKcal ?? null,
    totalDistanceM: w.totalDistanceM ?? null,
    avgHeartRate: w.avgHeartRate ?? null,
    maxHeartRate: w.maxHeartRate ?? null,
    minHeartRate: w.minHeartRate ?? null,
    stepCount: w.stepCount ?? null,
    // A kept track fills the climb when the source sent none, so the figure
    // lives on the workout row and no reader has to open the track for it.
    elevationM: w.elevationM ?? (route ? routeClimbM(route.geometry) : null),
    pauseDurationSec: w.pauseDurationSec ?? null,
    // `EXTERNAL` under a scoped credential, and nothing else: the route
    // refused any body that named a source, so nothing asserted is
    // discarded here. It also moves the dedup key into its own namespace,
    // so a bridge's ids can never collide with the phone's. A server-side
    // importer names its own source (`sourceOverride`).
    source,
    externalId: w.externalId ?? null,
    externalSourceVersion: w.externalSourceVersion ?? null,
    metadata: metadata ? (metadata as Prisma.InputJsonValue) : Prisma.JsonNull,
    // Apple's zones belong to an Apple Health workout; under any other source
    // they would be shown as Apple's without being so.
    ...(w.heartRateZones && source === "APPLE_HEALTH"
      ? { heartRateZones: w.heartRateZones }
      : {}),
  };
  return {
    index,
    row,
    route,
    samples,
    dedupKey: w.externalId ? { source, externalId: w.externalId } : null,
  };
}
