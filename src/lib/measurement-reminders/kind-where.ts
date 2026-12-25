/**
 * The reminders that do not watch one of `hidden`, as a `where` fragment.
 *
 * A check-up can watch one kind of measurement, and its last completion is
 * then the date of the last such value. A reader whose grant does not open the
 * kind (`actingHiddenMeasurementTypes`) does not see the check-up either. One
 * without a kind stays; the null arm is spelled out because SQL's `NOT IN`
 * drops it.
 */
import type { MeasurementType, Prisma } from "@/generated/prisma/client";

export function reminderKindNotIn(
  hidden: readonly MeasurementType[],
): Prisma.MeasurementReminderWhereInput {
  if (hidden.length === 0) return {};
  return {
    OR: [
      { measurementType: null },
      { measurementType: { notIn: [...hidden] } },
    ],
  };
}
