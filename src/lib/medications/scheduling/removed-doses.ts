/**
 * The doses taken off a medication, as against those moved to another time.
 *
 * A changed plan goes on: its open dose stays open and the new time stands for
 * the old one. A plan, or one of its times, that has no successor is gone:
 * nobody is asked for its open dose, it was not missed, and a take that still
 * names it is not the next dose of another plan.
 *
 * Something was taken off when a change leaves fewer doses than there were.
 * What stays is matched by time and rhythm, then time, then rhythm, and else
 * the nearest time; the doses left over are the ones removed.
 */
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import { clockAt } from "@/lib/medications/scheduling/rolling-plans";
import {
  segmentRangeIntoEras,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";

interface PlannedDose {
  scheduleId: string;
  clock: string;
  rhythm: string;
  rolling: boolean;
  removedAt?: Date;
}

const LAST = new Date(8.64e15);
const DAY_MINUTES = 24 * 60;

function plannedDoses(schedules: readonly CanonicalSchedule[]): PlannedDose[] {
  return schedules
    .filter((s) => s.scheduleType !== "PRN")
    .flatMap((s) => {
      const rolling = Boolean(s.rollingIntervalDays);
      const times = s.timesOfDay.length > 0 ? s.timesOfDay : [s.windowStart];
      return (rolling ? times.slice(0, 1) : times).map((clock) => ({
        scheduleId: s.id,
        clock,
        rhythm: [
          s.rollingIntervalDays,
          s.rrule,
          s.daysOfWeek,
          s.cyclicOnWeeks,
          s.cyclicOffWeeks,
        ].join("|"),
        rolling,
      }));
    });
}

const minutesOf = (clock: string) => {
  const [hours = 0, minutes = 0] = clock.split(":").map(Number);
  return hours * 60 + minutes;
};

/** How far two doses are from being the same one; 0 is unchanged. */
function distance(a: PlannedDose, b: PlannedDose): number {
  const apart = Math.abs(minutesOf(a.clock) - minutesOf(b.clock));
  if (a.rhythm === b.rhythm) return apart === 0 ? 0 : 1 + apart;
  return apart === 0 ? 1 : 1 + DAY_MINUTES + apart;
}

/** Each dose of a plan with the one it became; the rest were taken off. */
function successors(
  before: readonly PlannedDose[],
  after: readonly PlannedDose[],
): Map<PlannedDose, PlannedDose> {
  const pairs = before
    .flatMap((a) => after.map((b) => ({ a, b, far: distance(a, b) })))
    .sort((x, y) => x.far - y.far);
  const found = new Map<PlannedDose, PlannedDose>();
  const used = new Set<PlannedDose>();
  for (const { a, b } of pairs) {
    if (found.has(a) || used.has(b)) continue;
    found.set(a, b);
    used.add(b);
  }
  return found;
}

/** The planned doses of each stretch of the plan, the one in force last. */
function dosesOfEras(
  schedules: readonly CanonicalSchedule[],
  revisions: readonly ScheduleRevisionLike[],
  oneShot: boolean,
): PlannedDose[][] {
  const eras = segmentRangeIntoEras(
    { from: new Date(0), to: LAST },
    [...revisions],
    [...schedules],
    { oneShot },
  );
  const doses = eras.map((era) => plannedDoses(era.schedules));
  for (let i = eras.length - 2; i >= 0; i--) {
    const after = doses[i + 1]!;
    const shrunk = after.length < doses[i]!.length;
    const became = successors(doses[i]!, after);
    for (const dose of doses[i]!) {
      const next = became.get(dose);
      dose.removedAt = next
        ? next.removedAt
        : shrunk
          ? eras[i + 1]!.from
          : undefined;
    }
  }
  return doses;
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

/**
 * The slots still open when their dose was taken off. The ledger has none of
 * them, and no row for a reminder that stood on one.
 */
export function openWhenRemoved(
  input: Parameters<typeof removalOfSlots>[0] & { answers: readonly Date[] },
) {
  const removalOf = removalOfSlots(input);
  const answered = new Set(input.answers.map((at) => at.getTime()));
  const gone = new Set<number>();
  return {
    has: (slot: SlotBand): boolean => {
      const removedAt = removalOf(slot);
      const at = slot.at.getTime();
      if (!removedAt || slot.overdueEnd <= removedAt || answered.has(at)) {
        return false;
      }
      gone.add(at);
      return true;
    },
    isGone: (at: Date, left: readonly SlotBand[]): boolean =>
      gone.has(at.getTime()) &&
      !left.some((slot) => slot.at.getTime() === at.getTime()),
  };
}

/** Whether the time a take names was last that of a dose taken off. */
export function namesRemovedDose(
  input: Parameters<typeof removalOfSlots>[0],
  named: Date,
): boolean {
  const { schedules, revisions, oneShot, timeZone } = input;
  const clock = clockAt(named, timeZone);
  const last = dosesOfEras(schedules, revisions, oneShot)
    .reverse()
    .map((doses) => doses.filter((dose) => dose.clock === clock))
    .find((doses) => doses.length > 0);
  return last !== undefined && last.every((dose) => dose.removedAt);
}
