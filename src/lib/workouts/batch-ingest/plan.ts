/**
 * What each surviving entry of a workout batch does to the store: insert a
 * new workout, hand a stored one the series, track or Apple zones it lacks,
 * correct a hand-entered one in place, or nothing (a duplicate).
 */
import { prisma } from "@/lib/db";
import type { Prisma, MeasurementSource } from "@/generated/prisma/client";

import {
  missingPerformanceFigures,
  type WorkoutPerformanceKey,
} from "@/lib/workouts/performance-metrics";

import { routeClimbM } from "@/lib/workouts/route-climb";

import type { EntryResult, PreparedWorkout } from "./entries";

/** Performance figures an entry hands a stored workout that lacks them. */
export type PerformanceFigures = Partial<Record<WorkoutPerformanceKey, number>>;

/** The workout columns a hand-entered workout's resubmit may overwrite. */
export const MANUAL_OVERWRITE_FIELDS = [
  "sportType",
  "startedAt",
  "endedAt",
  "durationSec",
  "totalEnergyKcal",
  "totalDistanceM",
  "avgHeartRate",
  "maxHeartRate",
  "minHeartRate",
  "stepCount",
  "elevationM",
  "pauseDurationSec",
] as const;
type ManualOverwriteField = (typeof MANUAL_OVERWRITE_FIELDS)[number];
export type ManualOverwriteValues = {
  [K in ManualOverwriteField]: string | number | Date | null;
};

/**
 * A workout entered by hand carries one id per form opening, and the form
 * resends it with the edited values when the person corrects a submit. Such a
 * resubmit is an edit of the stored row, the way a `stats:` measurement
 * re-post is. Every other id stays first-write-wins.
 */
function isManualOverwrite(source: unknown, externalId: string | null) {
  return (
    source === "MANUAL" &&
    externalId !== null &&
    externalId.startsWith("manual:")
  );
}

/**
 * Whether a manual resubmit's climb says nothing about the stored one: it is
 * missing because the track it comes from could not be read, or it is the
 * climb of a track being attached, which the write fills in with the track.
 */
function climbIsNoEdit(
  stored: ManualOverwriteValues,
  p: PreparedWorkout,
  attached: PreparedWorkout["route"],
): boolean {
  const sent = p.row.elevationM ?? null;
  if (sent === null) return p.omitted.includes("route");
  return (
    attached !== null &&
    stored.elevationM === null &&
    sent === routeClimbM(attached.geometry)
  );
}

/** The changed columns of a manual resubmit, or null when nothing differs. */
function manualOverwriteChanges(
  stored: ManualOverwriteValues,
  p: PreparedWorkout,
  attached: PreparedWorkout["route"],
): Partial<ManualOverwriteValues> | null {
  const sent = p.row;
  const changes: Partial<ManualOverwriteValues> = {};
  for (const field of MANUAL_OVERWRITE_FIELDS) {
    if (field === "elevationM" && climbIsNoEdit(stored, p, attached)) continue;
    const next = (sent[field] ?? null) as string | number | Date | null;
    const prev = stored[field];
    const same =
      next instanceof Date && prev instanceof Date
        ? next.getTime() === prev.getTime()
        : next === prev;
    if (!same) changes[field] = next;
  }
  return Object.keys(changes).length > 0 ? changes : null;
}

export interface WritePlan {
  toInsert: PreparedWorkout[];
  /**
   * Stored workouts this batch hands what they lack: a heart-rate series,
   * a GPS track, or both. Each part is null when the entry carried none or
   * the stored workout already has one.
   */
  toEnrich: Array<{
    index: number;
    workoutId: string;
    samples: PreparedWorkout["samples"];
    route: PreparedWorkout["route"];
    /**
     * The watch's figures (training effect, recovery time, running
     * dynamics) the stored workout does not show yet. Merged into its
     * metadata without replacing a key it already has.
     */
    figures: PerformanceFigures | null;
    /** Apple's zones, when the entry carries them and the workout has none. */
    zones: Prisma.InputJsonValue | null;
  }>;
  /**
   * Hand-entered workouts this batch edits in place. One that also brings a
   * part the stored workout lacks is in `toEnrich` too.
   */
  toOverwrite: Array<{
    index: number;
    workoutId: string;
    externalId: string;
    changes: Partial<ManualOverwriteValues>;
  }>;
  /** Survivors already settled as duplicates by the probe. */
  duplicates: number;
}

type StoredWorkout = {
  id: string;
  hasSeries: boolean;
  hasRoute: boolean;
  hasZones: boolean;
  metadata: unknown;
  values: ManualOverwriteValues;
};

/**
 * Only the write-time dedup survivors are probed against existing rows; the
 * dropped twins already carry a `duplicate` status and never reach the DB.
 *
 * The same probe answers every question: does the row exist, and does it
 * already carry a series and a track. `id` comes along so an enrichment can address the
 * stored workout without a second round trip.
 */
async function readStoredWorkouts(
  userId: string,
  survivors: PreparedWorkout[],
): Promise<Map<string, StoredWorkout>> {
  const dedupCandidates = survivors
    .map((p) => p.dedupKey)
    .filter((k): k is { source: string; externalId: string } => k !== null);

  const existing = dedupCandidates.length
    ? await prisma.workout.findMany({
        where: {
          userId,
          // Lists, not a condition per workout: the client keeps a compiled
          // plan per number of conditions (#2174). The key below decides.
          source: {
            in: [
              ...new Set(dedupCandidates.map((k) => k.source)),
            ] as MeasurementSource[],
          },
          externalId: { in: dedupCandidates.map((k) => k.externalId) },
        },
        select: {
          id: true,
          source: true,
          externalId: true,
          samples: { select: { workoutId: true } },
          route: { select: { workoutId: true } },
          sportType: true,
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
        },
      })
    : [];

  const existingByKey = new Map<string, StoredWorkout>();
  for (const row of existing) {
    if (row.externalId === null) continue;
    existingByKey.set(`${row.source}::${row.externalId}`, {
      id: row.id,
      hasSeries: row.samples !== null,
      hasRoute: row.route !== null,
      hasZones: row.heartRateZones !== null,
      metadata: row.metadata,
      values: {
        sportType: row.sportType,
        startedAt: row.startedAt,
        endedAt: row.endedAt,
        durationSec: row.durationSec,
        totalEnergyKcal: row.totalEnergyKcal,
        totalDistanceM: row.totalDistanceM,
        avgHeartRate: row.avgHeartRate,
        maxHeartRate: row.maxHeartRate,
        minHeartRate: row.minHeartRate,
        stepCount: row.stepCount,
        elevationM: row.elevationM,
        pauseDurationSec: row.pauseDurationSec,
      },
    });
  }
  return existingByKey;
}

/** Decide every survivor's write, settling the duplicates on the way. */
export async function planWorkoutWrites(
  userId: string,
  survivors: PreparedWorkout[],
  results: EntryResult[],
): Promise<WritePlan> {
  const existingByKey = await readStoredWorkouts(userId, survivors);
  const plan: WritePlan = {
    toInsert: [],
    toEnrich: [],
    toOverwrite: [],
    duplicates: 0,
  };
  /** Workouts already claimed by an earlier entry of THIS batch. */
  const enrichClaimed = new Set<string>();
  for (const p of survivors) {
    const keyTuple = p.dedupKey
      ? `${p.dedupKey.source}::${p.dedupKey.externalId}`
      : null;
    const known = keyTuple !== null ? existingByKey.get(keyTuple) : undefined;
    // `p.route` is already null while the account keeps no tracks, so
    // the opt-in needs no second check here.
    const samples = p.samples && !known?.hasSeries ? p.samples : null;
    const route = p.route && !known?.hasRoute ? p.route : null;
    if (
      known &&
      p.dedupKey &&
      isManualOverwrite(p.dedupKey.source, p.dedupKey.externalId)
    ) {
      const claimed = enrichClaimed.has(known.id);
      const changes = claimed
        ? null
        : manualOverwriteChanges(known.values, p, route);
      const attaches = !claimed && (samples !== null || route !== null);
      if (changes || attaches) enrichClaimed.add(known.id);
      if (changes) {
        plan.toOverwrite.push({
          index: p.index,
          workoutId: known.id,
          externalId: p.dedupKey.externalId,
          changes,
        });
      }
      if (attaches) {
        plan.toEnrich.push({
          index: p.index,
          workoutId: known.id,
          samples,
          route,
          figures: null,
          // Apple's zones never belong to a hand-entered workout.
          zones: null,
        });
      }
      if (!changes && !attaches) {
        results[p.index] = { index: p.index, status: "duplicate" };
        plan.duplicates += 1;
      }
    } else if (known) {
      // A file imported again after a release that reads more of it hands
      // the stored workout the figures it did not read the first time.
      const figures = missingPerformanceFigures(known.metadata, p.row.metadata);
      const zones =
        !known.hasZones && p.row.heartRateZones
          ? (p.row.heartRateZones as Prisma.InputJsonValue)
          : null;
      if (
        (samples || route || figures || zones) &&
        !enrichClaimed.has(known.id)
      ) {
        enrichClaimed.add(known.id);
        // Enrichment. The status is assigned after the write, because
        // a concurrent writer may get the series or the track in first —
        // in which case this entry is the plain duplicate it always was.
        // A second entry of this batch naming the same workout takes the
        // duplicate arm: one workout, one series, one track, one
        // `enriched`.
        plan.toEnrich.push({
          index: p.index,
          workoutId: known.id,
          samples,
          route,
          figures,
          zones,
        });
      } else {
        results[p.index] = { index: p.index, status: "duplicate" };
        plan.duplicates += 1;
      }
    } else {
      results[p.index] = { index: p.index, status: "inserted" };
      plan.toInsert.push(p);
    }
  }
  return plan;
}
