/**
 * The one definition of a day's exercise minutes as a device reports them.
 *
 * Apple writes `EXERCISE_MINUTES` (the exercise ring, not split by
 * intensity); Garmin and Withings write `MODERATE_ACTIVITY_MINUTES` and
 * `VIGOROUS_ACTIVITY_MINUTES`. A day's exercise minutes are all three:
 * Apple's count as moderate, and the day's total is moderate plus vigorous.
 * One source per local day, picked on the `steps` ladder the person set, so
 * Apple's minutes and a Garmin's are never added on one day.
 *
 * The activity score, the activity calendar and the exercise minutes
 * correlation channel all read through here, so
 * a Garmin or Withings day that earns exercise points also shows its minutes
 * on the calendar. `device-exercise-minutes-guard.test.ts` fails on any
 * other reader that names one of the three types.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import {
  pickCanonicalSourceRows,
  type SourcePickerRow,
} from "@/lib/analytics/source-priority";

import { EXERCISE_MINUTES_CHANNEL_KEY } from "@/lib/insights/correlation-channels";
import { userDayKey } from "@/lib/tz/format";

import type { ExerciseDay } from "./types";

/** The device minute types a day's exercise minutes are read from. */
export const DEVICE_EXERCISE_MINUTE_TYPES = [
  "EXERCISE_MINUTES",
  "MODERATE_ACTIVITY_MINUTES",
  "VIGOROUS_ACTIVITY_MINUTES",
] as const satisfies readonly MeasurementType[];

export function isDeviceExerciseMinuteType(type: string): boolean {
  return (DEVICE_EXERCISE_MINUTE_TYPES as readonly string[]).includes(type);
}

/**
 * The canonical device minute rows: of each local day, the one source the
 * `steps` ladder ranks first. Rows of other types are left out.
 */
export function canonicalDeviceMinuteRows<
  T extends SourcePickerRow & { type: MeasurementType; value: number },
>(
  rows: readonly T[],
  priority: unknown,
  dayOf: (date: Date, row: T) => string,
): T[] {
  return pickCanonicalSourceRows(
    rows.filter((row) => isDeviceExerciseMinuteType(row.type)),
    "steps",
    priority,
    dayOf,
  ).canonicalRows;
}

/** Each local day's moderate and vigorous minutes from canonical rows. */
export function deviceExerciseDays<
  T extends { type: MeasurementType; value: number; measuredAt: Date },
>(
  canonical: readonly T[],
  dayOf: (date: Date, row: T) => string,
): ExerciseDay[] {
  const days = new Map<string, ExerciseDay>();
  for (const row of canonical) {
    const day = dayOf(row.measuredAt, row);
    const slot = days.get(day) ?? { day, moderate: 0, vigorous: 0 };
    if (row.type === "VIGOROUS_ACTIVITY_MINUTES") slot.vigorous += row.value;
    // Apple does not split its exercise minutes; they count as moderate.
    else slot.moderate += row.value;
    days.set(day, slot);
  }
  return [...days.values()];
}

/** A day's exercise minutes: moderate plus vigorous, each minute once. */
export function exerciseMinutesOfDay(day: ExerciseDay): number {
  return day.moderate + day.vigorous;
}

/** A raw reading as the correlation window reads it, grouped by type. */
interface WindowRow {
  value: number;
  at: Date;
  source: SourcePickerRow["source"];
  deviceType: string | null;
  ingestTokenId: string | null;
  externalId: string | null;
}

/**
 * Each local day's exercise minutes from a window of rows grouped by type,
 * oldest first: the exercise minutes correlation channel.
 */
export function exerciseMinutesDaySeries(
  rowsByType: ReadonlyMap<string, readonly WindowRow[]>,
  priority: unknown,
  dayOf: (date: Date) => string,
): Array<{ day: string; value: number }> {
  const rows = DEVICE_EXERCISE_MINUTE_TYPES.flatMap((type) =>
    (rowsByType.get(type) ?? []).map((r) => ({
      ...r,
      type,
      measuredAt: r.at,
    })),
  );
  return deviceExerciseDays(
    canonicalDeviceMinuteRows(rows, priority, dayOf),
    dayOf,
  )
    .map((d) => ({ day: d.day, value: exerciseMinutesOfDay(d) }))
    .sort((a, b) => (a.day < b.day ? -1 : 1));
}

/**
 * Set the exercise minutes correlation channel on a window's day series from
 * the window's rows: the correlation scan's one reader of it.
 */
export function withExerciseMinutesChannel(
  byType: Map<string, Array<{ day: string; value: number }>>,
  rowsByType: ReadonlyMap<string, readonly WindowRow[]>,
  tz: string,
  priority: unknown,
): void {
  const series = exerciseMinutesDaySeries(rowsByType, priority, (d) =>
    userDayKey(d, tz),
  );
  if (series.length > 0) byType.set(EXERCISE_MINUTES_CHANNEL_KEY, series);
}
