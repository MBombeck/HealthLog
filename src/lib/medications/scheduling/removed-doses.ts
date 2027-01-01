/**
 * The doses taken off a medication, as against those moved to another time
 * (`planned-doses.ts`). Nobody is asked for the open one of them, it was not
 * missed, and a take that still names it is not the next dose of another plan.
 */
import {
  clockAt,
  plannedDosesOf,
  type PlannedDose,
} from "@/lib/medications/scheduling/planned-doses";
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import {
  erasOfPlan,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";

function dosesOfEras(
  schedules: readonly CanonicalSchedule[],
  revisions: readonly ScheduleRevisionLike[],
  oneShot: boolean,
): PlannedDose[][] {
  return plannedDosesOf(erasOfPlan(revisions, schedules, { oneShot }));
}

/** When the dose of a slot was taken off the medication, if it was. */
export function removalOfSlots(input: {
  schedules: readonly CanonicalSchedule[];
  revisions: readonly ScheduleRevisionLike[];
  oneShot: boolean;
  timeZone: string;
}): (slot: { scheduleId?: string; at: Date }) => Date | undefined {
  const { schedules, revisions, oneShot, timeZone } = input;
  if (revisions.length === 0) return () => undefined;
  const removed = dosesOfEras(schedules, revisions, oneShot)
    .flat()
    .filter((dose) => dose.removedAt);
  return ({ scheduleId, at }) =>
    removed.find(
      (dose) =>
        dose.scheduleId === scheduleId &&
        (dose.rolling || dose.clock === clockAt(at, timeZone)),
    )?.removedAt;
}

/** Whether the time a take names was last that of a dose taken off. */
export const namesRemovedDose = (
  input: Parameters<typeof removalOfSlots>[0],
  named: Date,
): boolean => timesOfRemovedDoses(input)(named);

/** {@link namesRemovedDose} for many, the plan read once. */
export function timesOfRemovedDoses(
  input: Parameters<typeof removalOfSlots>[0],
): (at: Date) => boolean {
  const { schedules, revisions, oneShot, timeZone } = input;
  if (revisions.length === 0) return () => false;
  const eras = dosesOfEras(schedules, revisions, oneShot).reverse();
  return (at) => {
    const clock = clockAt(at, timeZone);
    const last = eras
      .map((doses) => doses.filter((dose) => dose.clock === clock))
      .find((doses) => doses.length > 0);
    return last !== undefined && last.every((dose) => dose.removedAt);
  };
}
