/**
 * What became of each planned dose when the plan was changed.
 *
 * A changed plan goes on: 20:00 every day that becomes every seven days after
 * the last one is still that dose, and what was recorded for it still counts. A
 * plan, or one of its times, without a successor was taken off.
 *
 * The doses before and after a change are matched by time and rhythm, then
 * time, then rhythm, and else the nearest time. As many new times of a rhythm
 * as old ones are matched in the order of the day: 08:00 and 12:00 moved to
 * 11:00 and 20:00 are the morning and the evening one still. When a change
 * leaves fewer than there were, those left over are the ones taken off; when it
 * leaves as many or more, none was.
 */
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import { wallClockInTz } from "@/lib/tz/wall-clock";

export interface PlannedDose {
  scheduleId: string;
  clock: string;
  rhythm: string;
  /** Counted from the last dose. */
  rolling: boolean;
  previous?: PlannedDose;
  next?: PlannedDose;
  removedAt?: Date;
}

const DAY_MINUTES = 24 * 60;

/** The local "HH:mm" of an instant, as a plan writes its times. */
export function clockAt(at: Date, timeZone: string): string {
  const { hour, minute } = wallClockInTz(at, timeZone);
  return [hour, minute].map((n) => String(n).padStart(2, "0")).join(":");
}

/** The minutes of an "HH:mm". */
export const minutesOf = (clock: string) => {
  const [hours = 0, minutes = 0] = clock.split(":").map(Number);
  return hours * 60 + minutes;
};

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
          // Older rows say "every day" by naming no days at all.
          s.rrule ?? (rolling || s.daysOfWeek ? null : "FREQ=DAILY"),
          s.daysOfWeek,
          s.cyclicOnWeeks,
          s.cyclicOffWeeks,
        ].join("|"),
        rolling,
      }));
    });
}

/** How far two doses are from being the same one; 0 is unchanged. */
function distance(a: PlannedDose, b: PlannedDose): number {
  const apart = Math.abs(minutesOf(a.clock) - minutesOf(b.clock));
  if (a.rhythm === b.rhythm) return apart === 0 ? 0 : 1 + apart;
  return apart === 0 ? 1 : 1 + DAY_MINUTES + apart;
}

function match(before: readonly PlannedDose[], after: readonly PlannedDose[]) {
  const pairs = before
    .flatMap((a) => after.map((b) => ({ a, b, far: distance(a, b) })))
    .sort((x, y) => x.far - y.far);
  const join = (a: PlannedDose, b: PlannedDose) => {
    if (a.next || b.previous) return;
    a.next = b;
    b.previous = a;
  };
  for (const { a, b, far } of pairs) if (far <= 1) join(a, b);
  const byClock = (x: PlannedDose, y: PlannedDose) =>
    minutesOf(x.clock) - minutesOf(y.clock);
  for (const rhythm of new Set(before.map((dose) => dose.rhythm))) {
    const old = before.filter((d) => !d.next && d.rhythm === rhythm);
    const now = after.filter((d) => !d.previous && d.rhythm === rhythm);
    if (old.length !== now.length) continue;
    old.sort(byClock);
    now.sort(byClock).forEach((b, i) => join(old[i]!, b));
  }
  for (const { a, b } of pairs) join(a, b);
}

/** The planned doses of each stretch of the plan, oldest first, matched. */
export function plannedDosesOf(
  eras: readonly { from: Date; schedules: readonly CanonicalSchedule[] }[],
): PlannedDose[][] {
  const doses = eras.map((era) => plannedDoses(era.schedules));
  for (let i = eras.length - 2; i >= 0; i--) {
    const before = doses[i]!;
    const after = doses[i + 1]!;
    match(before, after);
    for (const dose of before) {
      if (dose.next) dose.removedAt = dose.next.removedAt;
      else if (after.length < before.length) dose.removedAt = eras[i + 1]!.from;
    }
  }
  return doses;
}

/** Whether a plan counts, or counted before a change, from the last dose. */
export function hadRollingPlan(medication: {
  schedules: readonly { rollingIntervalDays?: number | null }[];
  scheduleRevisions?: readonly { payload: unknown }[] | null;
}): boolean {
  return [
    medication.schedules,
    ...(medication.scheduleRevisions ?? []).map((r) => r.payload),
  ].some(
    (plans) =>
      Array.isArray(plans) &&
      plans.some((p: { rollingIntervalDays?: unknown }) =>
        Boolean(p?.rollingIntervalDays),
      ),
  );
}
