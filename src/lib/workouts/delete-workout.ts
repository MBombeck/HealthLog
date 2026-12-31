/**
 * `DELETE /api/workouts/{id}`: remove a workout, from any source.
 *
 * - Ownership: another user's row reads as missing, like the detail read.
 * - A workout with an external id leaves a tombstone behind
 *   (`src/lib/workouts/tombstones.ts`), in the same transaction, so the next
 *   sync of it from its source is dropped instead of written back. A workout
 *   entered by hand without one needs no memory.
 *
 * The row is removed outright; route, samples and insight rows cascade with
 * it. The insight's generation claim stays behind with a null workout id: it
 * is the day's cap ledger, and a delete must not hand the slot back. A
 * personal record the workout set would otherwise outlive it (the detector
 * only ever raises a stored best), so the records keyed on this workout go in
 * the same transaction and a silent detection pass re-derives the honest
 * best.
 */
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { enqueuePrDetection } from "@/lib/jobs/pr-detection";
import {
  lockPersonalRecordsForUser,
  workoutPrSlotsForSport,
} from "@/lib/personal-records/pr-detection-worker";
import { markStrainDaysStale } from "@/lib/insights/strain-stale";
import { rememberDeletedWorkout } from "@/lib/workouts/tombstones";

export type DeleteWorkoutOutcome = { kind: "not_found" } | { kind: "deleted" };

export async function deleteWorkout(args: {
  userId: string;
  id: string;
  ipAddress: string | null;
}): Promise<DeleteWorkoutOutcome> {
  const { userId, id } = args;
  const row = await prisma.workout.findUnique({
    where: { id },
    select: {
      id: true,
      userId: true,
      source: true,
      externalId: true,
      startedAt: true,
      sportType: true,
      durationSec: true,
      metadata: true,
    },
  });
  if (!row || row.userId !== userId) {
    return { kind: "not_found" };
  }

  const { removedRecords, remembered } = await prisma.$transaction(
    async (tx) => {
      // The detector reads the best workout and writes its record under this
      // same lock, so it either wrote before this delete (and the record goes
      // below) or reads after it (and never sees the workout).
      await lockPersonalRecordsForUser(tx, userId);
      const records = await tx.personalRecord.deleteMany({
        where: {
          userId: userId,
          source: row.source,
          ...(row.externalId !== null
            ? { metricSlot: { not: null }, externalId: row.externalId }
            : {
                // A legacy record carries no external id, so the start time
                // is all that ties it to this workout. Scope it to the slots
                // of this workout's sport so a record another sport set at
                // the same instant stays.
                metricSlot: { in: workoutPrSlotsForSport(row.sportType) },
                externalId: null,
                achievedAt: row.startedAt,
              }),
        },
      });
      const tombstoned = await rememberDeletedWorkout(tx, userId, row);
      await tx.workout.delete({ where: { id: row.id } });
      await markStrainDaysStale(tx, userId, [row.startedAt]);
      return { removedRecords: records.count, remembered: tombstoned };
    },
  );

  await auditLog("workout.delete", {
    userId: userId,
    ipAddress: args.ipAddress,
    details: {
      workoutId: id,
      sportType: row.sportType,
      source: row.source,
      tombstoned: remembered,
      personalRecordsRemoved: removedRecords,
    },
  });
  annotate({
    action: { name: "workout.delete", entity_type: "workout", entity_id: id },
    meta: {
      outcome: "deleted",
      source: row.source,
      tombstoned: remembered,
      personalRecordsRemoved: removedRecords,
    },
  });

  invalidateUserMeasurements(userId);

  if (removedRecords > 0) {
    try {
      await enqueuePrDetection(userId, { silent: true });
    } catch (err) {
      annotate({
        action: { name: "personal_records.detection_enqueue_failed" },
        meta: { error: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  return { kind: "deleted" };
}
