/**
 * The authoritative day totals of a summed series (steps): whole local days,
 * one source per day in the person's order, today included and still running.
 *
 * A client must not add up `points` for this. They start in the middle of the
 * first day and pick a day's source on the UTC day, so the sum differs from
 * the number the per-day chart shows.
 */
import type { MeasurementSource } from "@/generated/prisma/client";
import { readCanonicalCumulativeDayTotals } from "@/lib/measurements/cumulative-day-totals";
import { shiftDateKey } from "@/lib/tz/format";

import { KIND_TO_TYPE, type SeriesKind, type SeriesShared } from "./kinds";

interface SeriesDayTotal {
  /** Local calendar day, `YYYY-MM-DD`. */
  day: string;
  value: number;
  source: MeasurementSource;
}

/**
 * The last `days` local days up to `today` (the account's day key), oldest
 * first; a day without a reading is absent.
 */
export async function readSeriesDayTotals(
  userId: string,
  kind: SeriesKind,
  days: number,
  today: string,
  shared: SeriesShared,
): Promise<SeriesDayTotal[]> {
  const totals = await readCanonicalCumulativeDayTotals({
    userId,
    type: KIND_TO_TYPE[kind],
    timeZone: shared.tz,
    fromDateKey: shiftDateKey(today, 1 - days),
    toDateKey: today,
    priorityJson: shared.priorityJson,
  });
  return totals.map((t) => ({
    day: t.dateKey,
    value: Math.round(t.total),
    source: t.source,
  }));
}
