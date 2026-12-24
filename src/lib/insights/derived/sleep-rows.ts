/**
 * The sleep rows the sleep score and readiness read, once per request: both
 * take the rows of the last {@link SLEEP_ROWS_SPAN_DAYS} days from one read
 * (`memoizePerRequest`), and each keeps its own window. A wider window or a
 * past day's read goes to the database on its own.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { memoizePerRequest } from "@/lib/request-cache";
import { MS_PER_DAY } from "@/lib/time-constants";

import type { SleepRow } from "./sleep-score";

/** The days one shared read covers: readiness's 60 baseline nights and two. */
export const SLEEP_ROWS_SPAN_DAYS = 62;

/** The sleep rows from `since` up to `end` when given, oldest first. */
export function readSleepScoreRows(
  userId: string,
  since: Date,
  end: { lt?: Date; lte?: Date } = {},
): Promise<SleepRow[]> {
  return prisma.measurement.findMany({
    where: {
      userId,
      type: "SLEEP_DURATION" satisfies MeasurementType,
      deletedAt: null,
      measuredAt: { gte: since, ...end },
    },
    orderBy: { measuredAt: "asc" },
    // `source` + `deviceType` feed the canonical writer-dedup so a multi-source
    // night is counted ONCE, not summed across writers.
    select: {
      value: true,
      measuredAt: true,
      sleepStage: true,
      externalId: true,
      source: true,
      deviceType: true,
      ingestTokenId: true,
      timeZone: true,
    },
  });
}

/**
 * The sleep rows covering `windowDays` back from `now` (before `until`
 * when given): the request's shared read when it covers them, else a read
 * of their own. Callers filter to their window.
 */
export function readSleepRowsFor(
  userId: string,
  now: Date,
  windowDays: number,
  until?: Date,
): Promise<SleepRow[]> {
  const pastDay = until !== undefined && until.getTime() !== now.getTime();
  if (windowDays > SLEEP_ROWS_SPAN_DAYS || pastDay) {
    return readSleepScoreRows(
      userId,
      new Date(now.getTime() - windowDays * MS_PER_DAY),
      until ? { lt: until } : {},
    );
  }
  return memoizePerRequest(
    `sleep-rows:${userId}:${now.getTime()}:${until ? "until" : "open"}`,
    () =>
      readSleepScoreRows(
        userId,
        new Date(now.getTime() - SLEEP_ROWS_SPAN_DAYS * MS_PER_DAY),
        until ? { lt: until } : {},
      ),
    { readsOnly: true },
  );
}
