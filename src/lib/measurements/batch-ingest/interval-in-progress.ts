/**
 * An interval the phone sends before it is over (healthlog-iOS#65).
 *
 * A stand hour counts after a minute on the feet, so Apple Health hands out
 * 20:00 to 21:00 at 20:24. Its end is not a time anything was read at yet,
 * and a row is never dated ahead, so the reading gets the time it arrived.
 */
import type { MeasurementType } from "@/generated/prisma/client";

import type { PreparedEntry } from "./entries";

/** How far ahead a running interval may end: the length of a stand hour. */
const MAX_AHEAD_MS = 60 * 60 * 1000;

/**
 * `end`, or `now` for an interval that has begun and ends within the hour.
 * Anything else ahead keeps its end and meets the timestamp guard. A sleep
 * stage does too: its readers take the start from the end and the length.
 */
export function intervalReadingTime(
  type: MeasurementType,
  startDate: string,
  end: Date,
  now: Date,
): Date {
  const running =
    type !== "SLEEP_DURATION" &&
    new Date(startDate) <= now &&
    end > now &&
    end.getTime() - now.getTime() <= MAX_AHEAD_MS;
  return running ? now : end;
}

/**
 * Sent again, a sample first stored while it ran keeps the time it has: the
 * reconciler would move it to its end, and 23:00 to 24:00 to the next day.
 */
export function keepReadingTime(p: PreparedEntry, stored: Date): void {
  const end = (p.row.measuredAt as Date).getTime();
  const at = stored.getTime();
  if (
    p.row.type !== "SLEEP_DURATION" &&
    new Date(p.entry.startDate).getTime() <= at &&
    at < end &&
    end - at <= MAX_AHEAD_MS
  ) {
    p.row.measuredAt = stored;
  }
}
