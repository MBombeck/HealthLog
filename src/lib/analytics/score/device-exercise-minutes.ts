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
 * The activity score and the activity calendar both read through here, so
 * a Garmin or Withings day that earns exercise points also shows its minutes
 * on the calendar. `device-exercise-minutes-guard.test.ts` fails on any
 * other reader that names one of the three types.
 */
import type { MeasurementType } from "@/generated/prisma/client";
import {
  pickCanonicalSourceRows,
  type SourcePickerRow,
} from "@/lib/analytics/source-priority";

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
>(rows: readonly T[], priority: unknown, dayOf: (date: Date) => string): T[] {
  return pickCanonicalSourceRows(
    rows.filter((row) => isDeviceExerciseMinuteType(row.type)),
    "steps",
    priority,
    dayOf,
  ).canonicalRows;
}

/** Each local day's moderate and vigorous minutes from canonical rows. */
export function deviceExerciseDays(
  canonical: ReadonlyArray<{
    type: MeasurementType;
    value: number;
    measuredAt: Date;
  }>,
  dayOf: (date: Date) => string,
): ExerciseDay[] {
  const days = new Map<string, ExerciseDay>();
  for (const row of canonical) {
    const day = dayOf(row.measuredAt);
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
