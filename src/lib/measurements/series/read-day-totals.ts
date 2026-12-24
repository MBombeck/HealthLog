/**
 * The authoritative day totals of a summed series (steps): whole local days,
 * one source per day in the person's order, today included and still running.
 *
 * A client must not add up `points` for this. They start in the middle of the
 * first day and pick a day's source on the UTC day, so the sum differs from
 * the number the per-day chart shows.
 */
import {
  readCanonicalCumulativeDayTotals,
  type CumulativeDayTotal,
} from "@/lib/measurements/cumulative-day-totals";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";

import { KIND_TO_TYPE, type SeriesKind, type SeriesShared } from "./kinds";

/** Calendar days a reading's own zone can be ahead of the profile's by. */
const ZONE_LEAD_DAYS = 2;

/**
 * The last `days` local days up to the person's today, oldest first; a day
 * without a reading is absent. Today is the profile's, or a later day a
 * reading was already taken on: after a flight east the profile's zone is
 * still on the day before, and the chart shows the new day.
 */
export async function readSeriesDayTotals(
  userId: string,
  kind: SeriesKind,
  days: number,
  now: Date,
  shared: SeriesShared,
): Promise<CumulativeDayTotal[]> {
  const profileToday = userDayKey(now, shared.tz);
  const totals = await readCanonicalCumulativeDayTotals({
    userId,
    type: KIND_TO_TYPE[kind],
    timeZone: shared.tz,
    fromDateKey: shiftDateKey(profileToday, 1 - days),
    toDateKey: shiftDateKey(profileToday, ZONE_LEAD_DAYS),
    priorityJson: shared.priorityJson,
    now,
  });
  const newest = totals.at(-1)?.dateKey ?? profileToday;
  const today = newest > profileToday ? newest : profileToday;
  const first = shiftDateKey(today, 1 - days);
  return totals.filter((t) => t.dateKey >= first);
}
