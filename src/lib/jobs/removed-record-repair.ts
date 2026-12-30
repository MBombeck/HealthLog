/**
 * One-time repair of records two retired passes removed (#2223, #2228).
 *
 * Neither pass kept a list of what it took, and a person's own deletion
 * leaves the same soft-deleted row. So this brings back only the rows whose
 * own data say that a pass removed them, and leaves every doubtful one:
 *
 *   - **Doses.** Up to 1.50.2 the nightly slot cleanup matched each dose to
 *     the plan of today with a tolerance of hours. A dose of an earlier plan
 *     and one beside it fell on one slot, and the pass deleted one of them
 *     although both were taken or skipped. Every way a person deletes or
 *     moves a dose writes an audit entry; the pass wrote none. A row comes
 *     back when it was deleted in the pass's hour without a medication entry
 *     in the audit log around it, another answered dose of the medication
 *     lies within the tolerance, and none is close enough to be the same
 *     dose. A copy a second device sent stays deleted. So does a row deleted
 *     before the oldest audit entry this server keeps: the entry that would
 *     name the person may be gone.
 *   - **Steps.** The start-up consolidation folded the single step rows of a
 *     file import into a `MANUAL` day total. A later import with the full day
 *     then found deleted rows and added nothing. The imported rows come back
 *     and the total goes, when the total was written at the instant the rows
 *     were deleted and is exactly their sum. The pass folded every day of an
 *     account within moments, so the instant alone does not tell two days
 *     apart: a total takes only the rows of its own day.
 *
 * Both rows would otherwise be erased for good when their retention ends.
 * Stock is left alone: the pass gave a dose's units back, and the person may
 * have corrected the count since.
 *
 * A repaired account no longer matches the discovery, so a second start finds
 * nothing.
 */
import { dropPendingDeletion } from "@/lib/account-deletion/active-account";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { getAuditLogRetentionDays } from "@/lib/jobs/audit-log-cleanup";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { isP2002 } from "@/lib/prisma-errors";
import { recomputeBucketsForMeasurement } from "@/lib/rollups/measurement-rollups";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";

export const REMOVED_RECORD_REPAIR_QUEUE = "removed-record-repair";

const MS_PER_DAY = 86_400_000;

/** One account at a time: the repair is small and never urgent. */
export const REMOVED_RECORD_REPAIR_CONCURRENCY = 1;

export interface RemovedRecordRepairPayload {
  userId: string;
  enqueuedAt: string;
}

export interface RemovedRecordRepairSummary {
  dosesRestored: number;
  stepDaysRestored: number;
}

/** The rows of `user`, or of every account when null. */
const ofUser = (userId: string | null) =>
  userId === null ? Prisma.empty : Prisma.sql`AND r."user_id" = ${userId}`;

/**
 * Doses the nightly cleanup removed. It started at 03:28 Berlin time, the
 * zone every schedule of the worker runs in, and walked one account after the
 * other. Stored instants are UTC without a zone.
 */
const removedDoses = (userId: string | null, auditedSince: Date) => Prisma.sql`
  SELECT r."id", r."user_id" AS "userId", r."medication_id" AS "medicationId",
         r."scheduled_for" AS "scheduledFor"
  FROM medication_intake_events r
  WHERE r."deleted_at" >= ${auditedSince}
    ${ofUser(userId)}
    AND (r."taken_at" IS NOT NULL OR r."skipped")
    AND r."attribution_source" = 'AUTO'
    -- A mirrored dose is deleted by the phone's report, which left no trace.
    AND r."external_id" IS NULL
    AND r."apple_health_deleted_at" IS NULL
    AND (r."deleted_at" AT TIME ZONE 'UTC' AT TIME ZONE ${DEFAULT_TIMEZONE})::time
        BETWEEN '03:28' AND '05:00'
    AND NOT EXISTS (
      SELECT 1 FROM audit_logs a
      WHERE (a."user_id" = r."user_id" OR a."actor_user_id" = r."user_id")
        AND a."action" LIKE 'medication%'
        AND a."created_at" BETWEEN r."deleted_at" - interval '1 minute'
                               AND r."deleted_at" + interval '5 minutes'
    )
    AND EXISTS (
      SELECT 1 FROM medication_intake_events k
      WHERE k."medication_id" = r."medication_id" AND k."deleted_at" IS NULL
        AND (k."taken_at" IS NOT NULL OR k."skipped")
        AND k."scheduled_for" BETWEEN r."scheduled_for" - interval '12 hours'
                                  AND r."scheduled_for" + interval '12 hours'
    )
    AND NOT EXISTS (
      SELECT 1 FROM medication_intake_events k
      WHERE k."medication_id" = r."medication_id" AND k."deleted_at" IS NULL
        AND (k."taken_at" IS NOT NULL OR k."skipped")
        AND (
          k."scheduled_for" BETWEEN r."scheduled_for" - interval '1 hour'
                                AND r."scheduled_for" + interval '1 hour'
          OR k."taken_at" BETWEEN r."taken_at" - interval '1 hour'
                              AND r."taken_at" + interval '1 hour'
        )
    )`;

/**
 * Day totals the consolidation wrote over imported rows, with those rows. It
 * put each total on noon of the account's local day, so the day is the twelve
 * hours either side of it, whatever zone the account is in by now. On the day
 * the clocks change an hour of rows may be missing from the sum, and the day
 * stays folded.
 */
const foldedStepDays = (userId: string | null) => Prisma.sql`
  SELECT t."id" AS "totalId", t."user_id" AS "userId",
         t."measured_at" AS "totalAt",
         array_agg(r."id") AS "rowIds", array_agg(r."measured_at") AS "rowAt"
  FROM measurements t
  JOIN measurements r
    ON r."user_id" = t."user_id"
   AND r."type" = 'ACTIVITY_STEPS'
   AND r."source" <> 'COMPUTED'
   AND r."deleted_at" BETWEEN t."created_at" - interval '10 seconds'
                          AND t."created_at" + interval '10 seconds'
   AND r."measured_at" >= t."measured_at" - interval '12 hours'
   AND r."measured_at" < t."measured_at" + interval '12 hours'
  WHERE t."type" = 'ACTIVITY_STEPS'
    AND t."source" = 'MANUAL'
    AND t."deleted_at" IS NULL
    AND t."external_id" LIKE 'stats:HKQuantityTypeIdentifierStepCount:%'
    ${ofUser(userId)}
  GROUP BY t."id"
  HAVING bool_and(r."source" = 'IMPORT' AND r."deleted_by_person_at" IS NULL)
     AND abs(sum(r."value") - t."value") < 0.5`;

interface RemovedDose {
  id: string;
  userId: string;
  medicationId: string;
  scheduledFor: Date;
}

interface FoldedStepDay {
  totalId: string;
  userId: string;
  totalAt: Date;
  rowIds: string[];
  rowAt: Date[];
}

/** Since when the audit log is sure to hold every entry, with a day's margin. */
const auditedSince = (now: Date) =>
  new Date(now.getTime() - (getAuditLogRetentionDays() - 1) * MS_PER_DAY);

export async function runRemovedRecordRepairForUser(
  userId: string,
  now = new Date(),
): Promise<RemovedRecordRepairSummary> {
  // The registry imports this module for the queue's name; the schedule
  // resolution behind the refresh loads with the run.
  const { refreshDoseSlot } =
    await import("@/lib/medications/dose-day-refresh");
  const summary = { dosesRestored: 0, stepDaysRestored: 0 };
  const { timezone } = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { timezone: true },
  });

  for (const dose of await prisma.$queryRaw<RemovedDose[]>(
    removedDoses(userId, auditedSince(now)),
  )) {
    try {
      const { count } = await prisma.medicationIntakeEvent.updateMany({
        where: { id: dose.id, userId, deletedAt: { not: null } },
        data: { deletedAt: null, syncVersion: { increment: 1 } },
      });
      if (count === 0) continue;
    } catch (err) {
      // A live row took the slot since; that one is the record.
      if (isP2002(err)) continue;
      throw err;
    }
    summary.dosesRestored += 1;
    await refreshDoseSlot({ ...dose, tz: timezone });
  }

  for (const day of await prisma.$queryRaw<FoldedStepDay[]>(
    foldedStepDays(userId),
  )) {
    try {
      await prisma.$transaction([
        prisma.measurement.updateMany({
          where: { id: day.totalId, userId, deletedAt: null },
          data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
        }),
        prisma.measurement.updateMany({
          where: { id: { in: day.rowIds }, userId, deletedByPersonAt: null },
          data: { deletedAt: null, syncVersion: { increment: 1 } },
        }),
      ]);
    } catch (err) {
      if (isP2002(err)) continue;
      throw err;
    }
    summary.stepDaysRestored += 1;
    const utcDays = new Map(
      [day.totalAt, ...day.rowAt].map((at) => [
        Math.floor(at.getTime() / MS_PER_DAY),
        at,
      ]),
    );
    for (const at of utcDays.values()) {
      await recomputeBucketsForMeasurement(userId, "ACTIVITY_STEPS", at);
    }
  }
  return summary;
}

/** At start: one job for each account that holds such a row. */
export async function enqueueRemovedRecordRepair(
  startAfterSeconds = 0,
  now = new Date(),
): Promise<{ enqueued: number; skipped: number; error: string | null }> {
  const boss = getGlobalBoss();
  if (!boss) return { enqueued: 0, skipped: 0, error: null };
  try {
    const [doses, days] = await Promise.all([
      prisma.$queryRaw<RemovedDose[]>(removedDoses(null, auditedSince(now))),
      prisma.$queryRaw<FoldedStepDay[]>(foldedStepDays(null)),
    ]);
    const ids = [...new Set([...doses, ...days].map((row) => row.userId))];
    let enqueued = 0;
    for (const userId of await dropPendingDeletion(prisma, ids, (id) => id)) {
      const payload: RemovedRecordRepairPayload = {
        userId,
        enqueuedAt: new Date().toISOString(),
      };
      const jobId = await boss.send(REMOVED_RECORD_REPAIR_QUEUE, payload, {
        retryLimit: 3,
        retryDelay: 60,
        retryBackoff: true,
        singletonKey: `${REMOVED_RECORD_REPAIR_QUEUE}|${userId}`,
        ...(startAfterSeconds > 0 ? { startAfter: startAfterSeconds } : {}),
      });
      if (jobId) enqueued += 1;
    }
    return { enqueued, skipped: ids.length - enqueued, error: null };
  } catch (err) {
    return {
      enqueued: 0,
      skipped: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
