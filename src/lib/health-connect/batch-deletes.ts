/**
 * The rows a record became, taken back when Health Connect reports the record
 * deleted, beside `batch.ts`.
 */
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import {
  invalidateUserHealthContext,
  invalidateUserMeasurements,
} from "@/lib/cache/invalidate";
import {
  releaseHcCycleDetails,
  retireHcFlowDays,
} from "@/lib/cycle/health-connect-details";
import { cycleDeletionMark } from "@/lib/cycle/stored-data";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { hcExternalId } from "@/lib/import/health-connect/mapper";
import { HC_SOURCE } from "@/lib/import/health-connect/sink";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import { refreshHealthConnectDayTotals } from "@/lib/nutrition/meals/day-totals";
import { deleteMealsByExternalId } from "@/lib/nutrition/meals/write";
import { userDayKey } from "@/lib/tz/format";
import { deleteSourceWorkouts } from "@/lib/workouts/delete-by-external-ids";

/**
 * Soft-delete the rows the listed records became: `hc:<uuid>` and every
 * `hc:<uuid>:<n>` row (heart-rate samples, sleep stages) of this source, the
 * cycle days of a flow or period record, and the workout of that id. Answers the ids that removed anything; pushes the
 * removed rows' identities onto `touched` for the rollup tail.
 */
export async function deleteRecords(
  prisma: PrismaClient,
  userId: string,
  uuids: readonly string[],
  touched: Array<{ type: MeasurementType; measuredAt: Date }>,
  timezone: string,
): Promise<Set<string>> {
  const unique = [...new Set(uuids)];
  // Filled up to a power of two with ids no record has: the client keeps a
  // compiled plan per number of distinct conditions (#2174).
  const asked = [...unique];
  while (asked.length & (asked.length - 1)) asked.push(`none-${asked.length}`);
  const where = {
    userId,
    source: HC_SOURCE,
    deletedAt: null,
    OR: asked.flatMap((uuid) => [
      { externalId: hcExternalId(uuid) },
      { externalId: { startsWith: `${hcExternalId(uuid)}:` } },
    ]),
  };
  const rows = await prisma.measurement.findMany({
    where,
    select: { id: true, type: true, measuredAt: true, externalId: true },
  });
  const hit = new Set<string>();
  if (rows.length > 0) {
    await underMeasurementLock(prisma, userId, (tx) =>
      tx.measurement.updateMany({
        where: { userId, id: { in: rows.map((r) => r.id) }, deletedAt: null },
        data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
      }),
    );
    invalidateUserMeasurements(userId);
    for (const r of rows) {
      touched.push({ type: r.type, measuredAt: r.measuredAt });
      // `hc:<uuid>` or `hc:<uuid>:<n>`: the uuid is the second segment.
      const uuid = r.externalId?.split(":")[1];
      if (uuid) hit.add(uuid);
    }
  }
  for (const externalId of await deleteMeals(
    prisma,
    userId,
    timezone,
    unique.map((uuid) => hcExternalId(uuid)),
  )) {
    const uuid = externalId.split(":")[1];
    if (uuid) hit.add(uuid);
  }
  const mark = await cycleDeletionMark(prisma, userId);
  const days = await prisma.cycleDayLog.findMany({
    where: {
      userId,
      source: HC_SOURCE,
      deletedAt: null,
      OR: where.OR,
    },
    select: { id: true, date: true, externalId: true, hcRecordRefs: true },
  });
  if (days.length > 0) {
    await retireHcFlowDays(prisma, userId, timezone, days, mark);
    for (const d of days) {
      const uuid = d.externalId?.split(":")[1];
      if (uuid) hit.add(uuid);
    }
  }
  for (const uuid of await releaseHcCycleDetails(
    prisma,
    userId,
    timezone,
    unique,
  )) {
    hit.add(uuid);
  }
  const workouts = await deleteSourceWorkouts(
    userId,
    unique.map((uuid) => hcExternalId(uuid)),
    HC_SOURCE,
  );
  for (const externalId of workouts.deletedExternalIds) {
    const uuid = externalId.split(":")[1];
    if (uuid) hit.add(uuid);
  }
  return hit;
}

/**
 * The meals among `externalIds`, and the totals of their days without them, in
 * one transaction: a delete that landed alone would answer `not_found` on the
 * next try, and nothing would take the meal out of its day.
 */
async function deleteMeals(
  prisma: PrismaClient,
  userId: string,
  timezone: string,
  externalIds: readonly string[],
): Promise<string[]> {
  const { gone, changed } = await underMeasurementLock(
    prisma,
    userId,
    async (tx) => {
      const gone = await deleteMealsByExternalId(
        tx,
        userId,
        MEAL_SOURCE.HEALTH_CONNECT,
        externalIds,
      );
      // A meal has no zone of its own: its day is the profile's, as when it
      // was written.
      const days = new Set<string>();
      for (const at of gone.values()) days.add(userDayKey(at, timezone));
      const changed = await refreshHealthConnectDayTotals(
        tx,
        userId,
        timezone,
        days,
      );
      return { gone: [...gone.keys()], changed };
    },
  );
  if (changed > 0) invalidateUserHealthContext(userId);
  return gone;
}
