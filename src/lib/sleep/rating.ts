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
import { readNightSessions } from "@/lib/measurements/list/sleep-nights";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { localHmAsUtc, startOfLocalDayKey } from "@/lib/tz/local-day";
import { validateMeasurementRange } from "@/lib/measurements/value-ranges";

export {
  SLEEP_RATING_LEVELS,
  SLEEP_RATING_MAX,
  SLEEP_RATING_MIN,
  SLEEP_RATING_TYPE,
  sleepRatingDay,
  sleepRatingExternalId,
  sleepRatingLabelKey,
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

/** One night's rating, or null. */
export async function readSleepRating(
  userId: string,
  wakeDay: string,
): Promise<number | null> {
  return (await readSleepRatings(userId, [wakeDay])).get(wakeDay) ?? null;
}

/** Where a night's rating sits in time: the main sleep's end, else noon. */
async function ratingInstant(
  userId: string,
  wakeDay: string,
  tz: string,
): Promise<Date> {
  const priorityJson = await loadUserSourcePriority(userId);
  const { main } = pickMainNightAndNaps(
    (await readNightSessions(userId, wakeDay, tz, priorityJson)).sessions,
  );
  return main
    ? main.end
    : localHmAsUtc(startOfLocalDayKey(wakeDay, tz), tz, 12, 0);
}

/**
 * Rates a night, or rates it again: one row per wake day, overwritten in
 * place (a tombstoned row comes back). One upsert on the external-id unique,
 * so two taps racing each other end on one row. `created` is whether the
 * night had no live rating before.
 */
export async function writeSleepRating(args: {
  userId: string;
  wakeDay: string;
  rating: number;
  tz: string;
}): Promise<{ created: boolean; measuredAt: Date }> {
  // The route's schema already holds the scale; the shared band check stays
  // so no other caller can store a value off it.
  const outOfRange = validateMeasurementRange(SLEEP_RATING_TYPE, args.rating);
  if (outOfRange) throw new RangeError(outOfRange);
  const externalId = sleepRatingExternalId(args.wakeDay);
  const measuredAt = await ratingInstant(args.userId, args.wakeDay, args.tz);
  const key = {
    userId: args.userId,
    type: SLEEP_RATING_TYPE,
    source: "MANUAL" as const,
    externalId,
  };
  const before = await prisma.measurement.findUnique({
    where: { userId_type_source_externalId: key },
    select: { deletedAt: true },
  });
  await prisma.measurement.upsert({
    where: { userId_type_source_externalId: key },
    update: {
      value: args.rating,
      unit: SLEEP_RATING_UNIT,
      measuredAt,
      deletedAt: null,
      deletedByPersonAt: null,
      syncVersion: { increment: 1 },
    },
    create: {
      userId: args.userId,
      type: SLEEP_RATING_TYPE,
      source: "MANUAL",
      externalId,
      value: args.rating,
      unit: SLEEP_RATING_UNIT,
      measuredAt,
    },
  });
  return { created: before === null || before.deletedAt !== null, measuredAt };
}
