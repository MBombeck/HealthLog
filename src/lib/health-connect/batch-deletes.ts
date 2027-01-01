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
import type { PendingRow } from "@/lib/import/health-connect/pending";
import { releasedRow } from "@/lib/import/health-connect/released-rows";
import { HC_SOURCE } from "@/lib/import/health-connect/sink";
import { originApp } from "@/lib/measurements/reading-origin";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import { refreshHealthConnectDayTotals } from "@/lib/nutrition/meals/day-totals";
import { deleteMealsByExternalId } from "@/lib/nutrition/meals/write";
import { deletedInHealthLog } from "@/lib/sync/tombstone-repost";
import { userDayKey } from "@/lib/tz/format";
import { deleteSourceWorkouts } from "@/lib/workouts/delete-by-external-ids";

/**
 * The rows of the listed records: `hc:<uuid>` and every `hc:<uuid>:<n>`.
 * Filled up to a power of two with ids no record has: the client keeps a
 * compiled plan per number of distinct conditions (#2174).
 */
export function rowsOfRecords(uuids: readonly string[]) {
  const asked = [...uuids];
  while (asked.length & (asked.length - 1)) asked.push(`none-${asked.length}`);
  return asked.flatMap((uuid) => [
    { externalId: hcExternalId(uuid) },
    { externalId: { startsWith: `${hcExternalId(uuid)}:` } },
  ]);
}

/**
 * The sleep sessions among `nights` the person deleted whole. A stage is keyed
 * by where it starts, so a revised night would come back under new ids.
 *
 * A night of which every stage sent is one the person deleted is kept out as
 * well: nothing of it would be written, and the stages still shown would go.
 *
 * A night is not deleted whole when a stage of it was there after the
 * person's last deletion: one written before (the person left it, or brought
 * it back), or one written since over a deleted stage (an import brought the
 * night back with its stages moved). A stage written since beyond the deleted
 * ones says nothing: 1.50 added those to a deleted night. A stage Health
 * Connect took back no longer names its record; it counts when it lies in the
 * night and comes from the same app. A deletion without a mark counts as the
 * person's: a copy made on 1.50 brings those back after the migrations ran.
 */
export async function nightsDeletedByPerson(
  prisma: PrismaClient,
  userId: string,
  nights: ReadonlyArray<{ uuid: string; rows: readonly PendingRow[] }>,
): Promise<Set<string>> {
  const whole = new Set<string>();
  if (nights.length === 0) return whole;
  const sleep = { userId, source: HC_SOURCE, type: "SLEEP_DURATION" } as const;
  const select = {
    externalId: true,
    externalSourceVersion: true,
    measuredAt: true,
    sleepStage: true,
    value: true,
    createdAt: true,
    deletedAt: true,
    appleHealthDeletedAt: true,
  } as const;
  const stored = await prisma.measurement.findMany({
    where: {
      ...sleep,
      OR: rowsOfRecords([...new Set(nights.map((n) => n.uuid))]),
    },
    select,
  });
  for (const { uuid, rows } of nights) {
    const own = stored.filter((r) => r.externalId?.split(":")[1] === uuid);
    const byPerson = own.filter(deletedInHealthLog);
    if (byPerson.length === 0) continue;
    const refused = (row: PendingRow) =>
      byPerson.some(
        (d) =>
          d.externalId === row.externalId ||
          (d.measuredAt.getTime() === row.measuredAt.getTime() &&
            d.sleepStage === row.sleepStage),
      );
    if (rows.every(refused)) {
      whole.add(uuid);
      continue;
    }
    const last = new Date(
      Math.max(...byPerson.map((r) => r.deletedAt!.getTime())),
    );
    const startOf = (r: { measuredAt: Date; value: number }) =>
      r.measuredAt.getTime() - r.value * 60_000;
    const thereSince = (r: (typeof stored)[number]) => {
      if (r.deletedAt !== null && r.deletedAt <= last) return false;
      if (r.createdAt < last) return true;
      const middle = (startOf(r) + r.measuredAt.getTime()) / 2;
      return byPerson.some(
        (d) => startOf(d) < middle && middle <= d.measuredAt.getTime(),
      );
    };
    if (own.some(thereSince)) continue;
    const span = [...byPerson, ...rows];
    const takenBack = await prisma.measurement.findMany({
      where: {
        ...sleep,
        externalId: null,
        deletedAt: { gt: last },
        measuredAt: {
          gt: new Date(Math.min(...span.map(startOf))),
          lte: new Date(Math.max(...span.map((r) => r.measuredAt.getTime()))),
        },
      },
      select,
    });
    const apps = new Set(
      [
        ...byPerson.map((r) => originApp(r.externalSourceVersion)),
        ...rows.map((r) => originApp(r.origin)),
      ].filter((app) => app !== null),
    );
    const sameApp = (r: (typeof stored)[number]) => {
      const app = originApp(r.externalSourceVersion);
      return app === null || apps.size === 0 || apps.has(app);
    };
    if (!takenBack.some((r) => sameApp(r) && thereSince(r))) whole.add(uuid);
  }
  return whole;
}

/** Which of the rows `ids` had their time edited, as the audit log has it. */
async function timeCorrectedByPerson(
  prisma: PrismaClient,
  userId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const edits = await prisma.auditLog.findMany({
    where: {
      userId,
      action: "measurement.update",
      details: { contains: '"measuredAt"' },
    },
    select: { details: true },
  });
  return new Set(
    ids.filter((id) => edits.some((e) => e.details?.includes(`"${id}"`))),
  );
}

/**
 * Take back the stages a sleep session sent again no longer has. Its rows are
 * keyed by where a stage starts, so a night whose stages moved would keep the
 * old ones beside the new. Called before the session's `rows` are written.
 * A stage whose time the person corrected stays while the session has it.
 */
export async function retireDroppedStages(
  prisma: PrismaClient,
  userId: string,
  uuids: readonly string[],
  rows: readonly PendingRow[],
  touched: Array<{ type: MeasurementType; measuredAt: Date }>,
): Promise<void> {
  if (uuids.length === 0) return;
  const key = (r: {
    externalId: string | null;
    measuredAt: Date;
    sleepStage: string | null;
  }) => `${r.externalId}|${r.measuredAt.getTime()}|${r.sleepStage}`;
  const kept = new Set(rows.map(key));
  const stored = await prisma.measurement.findMany({
    where: {
      userId,
      source: HC_SOURCE,
      type: "SLEEP_DURATION",
      deletedAt: null,
      OR: rowsOfRecords([...new Set(uuids)]),
    },
    select: {
      id: true,
      type: true,
      measuredAt: true,
      externalId: true,
      sleepStage: true,
    },
  });
  const moved = stored.filter((r) => !kept.has(key(r)));
  const sent = new Set(rows.map((r) => r.externalId));
  const corrected = await timeCorrectedByPerson(
    prisma,
    userId,
    moved.filter((r) => sent.has(r.externalId!)).map((r) => r.id),
  );
  const dropped = moved.filter((r) => !corrected.has(r.id));
  if (dropped.length === 0) return;
  await underMeasurementLock(prisma, userId, (tx) =>
    tx.measurement.updateMany({
      where: { userId, id: { in: dropped.map((r) => r.id) }, deletedAt: null },
      data: releasedRow(),
    }),
  );
  invalidateUserMeasurements(userId);
  touched.push(
    ...dropped.map(({ type, measuredAt }) => ({ type, measuredAt })),
  );
}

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
  const where = {
    userId,
    source: HC_SOURCE,
    deletedAt: null,
    OR: rowsOfRecords(unique),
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
        data: releasedRow(),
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
