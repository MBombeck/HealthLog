/**
 * A take the change before this one put on a slot of its plan, for the plan
 * that follows: as if that change had never been.
 *
 * Taken at eight, the daily tablet went to 20:00 with a wrong weekday picked at
 * half past eleven. Put right ten minutes later to Saturdays, or to twice a day,
 * the take was read as one of a weekly plan at 20:00: Saturday's date was left
 * out, and this evening's dose was taken already.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { firstSlotOf } from "@/lib/medications/scheduling/moved-slots";
import {
  clockAt,
  plannedDosesOf,
  type PlannedDose,
} from "@/lib/medications/scheduling/planned-doses";
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import {
  daysApart,
  firstDateOf,
  isSameDose,
  rhythmOf,
} from "@/lib/medications/scheduling/same-dose";
import { getUserTodayBounds } from "@/lib/tz/local-day";
import { lineOf, rhythmIn, type Lookup } from "./earlier-plans";

export function takeMovedBefore(
  { loaded, rows, ctx, now, recordOf }: Lookup,
  dose: PlannedDose,
  after: readonly CanonicalSchedule[],
  slotsBefore: (dose: PlannedDose, from: Date, to: Date) => Date[],
  slotsOf: (dose: PlannedDose, from: Date, to: Date) => Date[],
): { from: Date; to: Date; row: MedicationIntakeEvent } | undefined {
  const userTz = ctx.timeZone;
  const revisions = loaded.medication.scheduleRevisions ?? [];
  const { start, end } = getUserTodayBounds(now, userTz);
  if (dose.rolling || revisions.length === 0) return undefined;
  const { line } = lineOf(loaded, dose);
  const since = line[0]?.era.from;
  const isTakenAsNeeded = (at: Date) => !line.some(({ era }) => era.from <= at);
  const [due] = slotsBefore(dose, start, end);
  const byTheClock = due && recordOf(due);
  // Taken as needed and read as today's dose, on no slot of its own.
  const isReadAsDue =
    byTheClock?.takenAt && +byTheClock.scheduledFor === +byTheClock.takenAt;
  const row = rows.find(
    (r) =>
      r.takenAt !== null &&
      !r.skipped &&
      since !== undefined &&
      r.takenAt < since &&
      r.scheduledFor >= start &&
      ((isReadAsDue && r === byTheClock && isTakenAsNeeded(r.takenAt)) ||
        (clockAt(r.scheduledFor, userTz) === dose.clock &&
          +firstSlotOf(revisions, r.scheduledFor) !== +r.scheduledFor)),
  );
  if (!row) return undefined;
  const takenAt = row.takenAt!;
  const from = row.scheduledFor;
  const origin = firstSlotOf(revisions, from);
  const then = line.find(({ era }) => era.from <= takenAt);
  const [today] = slotsOf(dose.next!, start, end);
  if (!then) {
    // Taken as needed: on chosen weekdays it is the dose of its day.
    const plan = after.find(({ id }) => id === dose.next!.scheduleId)!;
    const isOfItsDay =
      today !== undefined &&
      daysApart(takenAt, today, userTz) === 0 &&
      rhythmOf(plan, dose.next!.clock, now, ctx) > 1;
    return isOfItsDay ? undefined : { from, to: origin, row };
  }
  const heir = plannedDosesOf([
    { from: new Date(0), schedules: then.era.schedules },
    { from: now, schedules: after },
  ])[0]!.find(
    ({ scheduleId, clock }) =>
      scheduleId === then.dose.scheduleId && clock === then.dose.clock,
  )?.next;
  if (!heir) return undefined;
  // Counted from the last dose, it counts from the take and not from the slip.
  if (heir.rolling) return { from, to: origin, row };
  // Of fixed days it is also the dose of its slot's day, taken the day before.
  const days = [takenAt, ...(then.dose.rolling ? [] : [origin])];
  const isItsDay = (slot: Date) =>
    days.some((day) => daysApart(slot, day, userTz) === 0);
  const [ofToday] = slotsOf(heir, start, end);
  if (ofToday && isItsDay(ofToday)) return { from, to: ofToday, row };
  const first = firstDateOf({
    plan: after.find(({ id }) => id === heir.scheduleId)!,
    clock: heir.clock,
    old: rhythmIn(then, takenAt, ctx),
    now,
    ctx,
    userTz,
  });
  const isLeftOut =
    first &&
    (isItsDay(first.to) || isSameDose({ at: takenAt, ...first, userTz }));
  return { from, to: isLeftOut ? first.to : origin, row };
}
