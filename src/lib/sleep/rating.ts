/**
 * The person's own rating of a night: the sleep-quality item of the
 * Consensus Sleep Diary (Carney et al. 2012), five levels from very poor (1)
 * to very good (5), one per night.
 *
 * Stored as a `SLEEP_QUALITY_SELF` measurement, one MANUAL row per wake day
 * under `externalId` `sleep-rating:<YYYY-MM-DD>`: a new rating of the same
 * night overwrites the row, a removal tombstones it like any reading the
 * person deletes. Nights are rebuilt from stage rows at read time and have no
 * table, so the wake day is the night's key everywhere (`GET
 * /api/sleep/night?date=` answers for the same day). The row's `measuredAt`
 * is the main sleep's end, or noon of the wake day when no night is on
 * record, so the reading lands on that day in every list and series.
 *
 * It feeds no score: the sleep score, readiness and the health score never
 * read it (`SCORE_EXCLUDED_TYPES` guard).
 */
import { prisma } from "@/lib/db";
import { pickMainNightAndNaps } from "@/lib/analytics/sleep-night";
import {
  NIGHT_READ_REACH_MS,
  SLEEP_ROW_ORDER,
  SLEEP_ROW_SELECT,
  readNightSessions,
} from "@/lib/measurements/list/sleep-nights";
import { reconstructSleepSessions } from "@/lib/analytics/sleep-night";
import type { SleepSession } from "@/lib/analytics/sleep-night";
import { localDayWindow } from "@/lib/tz/local-day";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { localHmAsUtc, startOfLocalDayKey } from "@/lib/tz/local-day";
import { validateMeasurementRange } from "@/lib/measurements/value-ranges";

export {
  SLEEP_RATING_MAX,
  SLEEP_RATING_MIN,
  SLEEP_RATING_TYPE,
} from "@/lib/sleep/rating-levels";
import {
  SLEEP_RATING_TYPE,
  sleepRatingDay,
  sleepRatingExternalId,
} from "@/lib/sleep/rating-levels";

export const SLEEP_RATING_UNIT = "score";

/** The ratings of the given wake days, by day; a day without one is absent. */
export async function readSleepRatings(
  userId: string,
  wakeDays: readonly string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (wakeDays.length === 0) return out;
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      type: SLEEP_RATING_TYPE,
      source: "MANUAL" as const,
      externalId: { in: wakeDays.map(sleepRatingExternalId) },
      deletedAt: null,
    },
    select: { externalId: true, value: true },
  });
  for (const row of rows) {
    const day = sleepRatingDay(row.externalId);
    if (day) out.set(day, row.value);
  }
  return out;
}

/**
 * One night's sessions and its rating in one statement: the night's stage
 * rows (`readNightSessions`) and the rating row, which always sits inside the
 * same reach, since it is written at the main sleep's end or at noon of the
 * wake day (`ratingInstant`). The night page reads both on every visit.
 */
export async function readNightAndRating(
  userId: string,
  wakeDay: string,
  tz: string,
  priorityJson: unknown,
): Promise<{ sessions: SleepSession[]; rating: number | null }> {
  const { dayStart, dayEnd } = localDayWindow(wakeDay, tz);
  const rows = await prisma.measurement.findMany({
    where: {
      userId,
      deletedAt: null,
      measuredAt: {
        gte: new Date(dayStart.getTime() - NIGHT_READ_REACH_MS),
        lte: new Date(dayEnd.getTime() + NIGHT_READ_REACH_MS),
      },
      OR: [
        { type: "SLEEP_DURATION" },
        {
          type: SLEEP_RATING_TYPE,
          source: "MANUAL",
          externalId: sleepRatingExternalId(wakeDay),
        },
      ],
    },
    orderBy: SLEEP_ROW_ORDER,
    select: { ...SLEEP_ROW_SELECT, type: true },
  });
  let rating: number | null = null;
  const stageRows = [];
  for (const { type, ...row } of rows) {
    if (type === SLEEP_RATING_TYPE) rating = row.value;
    else stageRows.push(row);
  }
  const sessions = reconstructSleepSessions(stageRows, tz, priorityJson).filter(
    (s) => s.night === wakeDay,
  );
  return { sessions, rating };
}

/** Where a night's rating sits in time: the main sleep's end, else noon. */
async function ratingInstant(
  userId: string,
  wakeDay: string,
  tz: string,
  priorityJson: unknown,
): Promise<Date> {
  const { main } = pickMainNightAndNaps(
    (await readNightSessions(userId, wakeDay, tz, priorityJson)).sessions,
  );
  return main
    ? main.end
    : localHmAsUtc(startOfLocalDayKey(wakeDay, tz), tz, 12, 0);
}

interface SleepRatingWrite {
  userId: string;
  wakeDay: string;
  rating: number;
  tz: string;
  /**
   * The account's source priority (`loadUserSourcePriority`), read here when
   * the caller has not read it once for many nights.
   */
  priorityJson?: unknown;
}

/** The row a rating is stored as: its key and what it holds. */
async function ratingRow(args: SleepRatingWrite) {
  // The route's schema already holds the scale; the shared band check stays
  // so no other caller can store a value off it.
  const outOfRange = validateMeasurementRange(SLEEP_RATING_TYPE, args.rating);
  if (outOfRange) throw new RangeError(outOfRange);
  const externalId = sleepRatingExternalId(args.wakeDay);
  const priorityJson =
    args.priorityJson === undefined
      ? await loadUserSourcePriority(args.userId)
      : args.priorityJson;
  const measuredAt = await ratingInstant(
    args.userId,
    args.wakeDay,
    args.tz,
    priorityJson,
  );
  return {
    key: {
      userId: args.userId,
      type: SLEEP_RATING_TYPE,
      source: "MANUAL" as const,
      externalId,
    },
    values: { value: args.rating, unit: SLEEP_RATING_UNIT, measuredAt },
  };
}

/**
 * Rates a night that never had a rating. Null when it has one, or had one
 * that was deleted: whoever may only add leaves both as they are. One insert
 * that skips a taken key, so a rating saved beside it is not written over.
 */
export async function addSleepRating(
  args: SleepRatingWrite,
): Promise<{ created: boolean; measuredAt: Date } | null> {
  const { key, values } = await ratingRow(args);
  const { count } = await prisma.measurement.createMany({
    data: [{ ...key, ...values }],
    skipDuplicates: true,
  });
  return count === 0 ? null : { created: true, measuredAt: values.measuredAt };
}

/**
 * Rates a night, or rates it again: one row per wake day, overwritten in
 * place (a tombstoned row comes back). One upsert on the external-id unique,
 * so two taps racing each other end on one row. `created` is whether the
 * night had no live rating before.
 */
export async function writeSleepRating(
  args: SleepRatingWrite,
): Promise<{ created: boolean; measuredAt: Date }> {
  const { key, values } = await ratingRow(args);
  const before = await prisma.measurement.findUnique({
    where: { userId_type_source_externalId: key },
    select: { deletedAt: true },
  });
  await prisma.measurement.upsert({
    where: { userId_type_source_externalId: key },
    update: {
      ...values,
      deletedAt: null,
      deletedByPersonAt: null,
      syncVersion: { increment: 1 },
    },
    create: { ...key, ...values },
  });
  return {
    created: before === null || before.deletedAt !== null,
    measuredAt: values.measuredAt,
  };
}
