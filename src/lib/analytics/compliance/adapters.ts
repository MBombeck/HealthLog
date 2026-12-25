/** Adapters from the compliance call shapes to the scheduling engine's. */
import {
  buildCanonicalSchedule,
  buildRecurrenceContext,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import type {
  ComplianceIntakeInstant,
  ComplianceMedicationContext,
  ComplianceSchedule,
} from "./types";

/** The engine's context over the medication's own (latest) course window. */
export function toRecurrenceCtx(ctx: ComplianceMedicationContext, id: string) {
  return buildRecurrenceContext({
    medication: {
      id,
      startsOn: ctx.startsOn,
      endsOn: ctx.endsOn,
      endedAt: ctx.endedAt,
      oneShot: ctx.oneShot,
      createdAt: ctx.createdAt,
    },
    userTz: ctx.timeZone,
    lastIntakeAt: ctx.lastIntakeAt,
  });
}

/** Fill in what a compliance caller may leave out of a schedule row. */
export function toScheduleRow(
  s: ComplianceSchedule,
  id: string,
): WorkerScheduleRow {
  return {
    id,
    windowStart: s.windowStart,
    windowEnd: s.windowEnd,
    daysOfWeek: s.daysOfWeek ?? null,
    timesOfDay: s.timesOfDay ?? [],
    reminderGraceMinutes: s.reminderGraceMinutes ?? null,
    rrule: s.rrule ?? null,
    rollingIntervalDays: s.rollingIntervalDays ?? null,
    scheduleType: s.scheduleType ?? "SCHEDULED",
    cyclicOnWeeks: s.cyclicOnWeeks ?? null,
    cyclicOffWeeks: s.cyclicOffWeeks ?? null,
    doseWindows: s.doseWindows,
  };
}

export function toCanonicalSchedule(
  s: ComplianceSchedule,
  id: string,
): CanonicalSchedule {
  return buildCanonicalSchedule(toScheduleRow(s, id));
}

/**
 * The non-skipped take instants at or before `now`, ascending: the anchors of
 * a rolling cadence's retrospective grid.
 */
export function intakeInstantsAtOrBefore(
  intakes: ComplianceIntakeInstant[],
  now: Date,
): Date[] {
  return intakes
    .filter((e) => !e.skipped && e.takenAt !== null && e.takenAt <= now)
    .map((e) => e.takenAt as Date)
    .sort((a, b) => a.getTime() - b.getTime());
}
