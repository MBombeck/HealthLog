/**
 * A stored schedule as the body of a schedule write.
 *
 * `PUT /api/medications/{id}` replaces the whole schedule list, so a field an
 * editor leaves out is gone. Every editor of a stored schedule starts from
 * `scheduleInputFrom` and overrides the one thing it edits; none picks its own
 * list of fields. The return is checked against the write schema's keys, so a
 * field added there does not compile until it is carried here.
 */
import type { z } from "zod/v4";

import { parseScheduleRecurrence } from "@/lib/medication-schedule";
import type { scheduleSchema } from "@/lib/validations/medication";

/** One entry of `schedules` as the create and the update take it. */
export type ScheduleInput = z.input<typeof scheduleSchema>;

/** A schedule row as the medication reads serve it. */
export interface StoredSchedule {
  windowStart: string;
  windowEnd: string;
  label: string | null;
  dose: string | null;
  /** The slot's own units; null inherits the medication's. */
  unitsPerDose?: number | null;
  /** The serialized weekday column, see `parseScheduleRecurrence`. */
  daysOfWeek: string | null;
  timesOfDay?: string[];
  rrule?: string | null;
  rollingIntervalDays?: number | null;
  reminderGraceMinutes?: number | null;
  scheduleType?: string | null;
  cyclicOnWeeks?: number | null;
  cyclicOffWeeks?: number | null;
  doseWindows?: ScheduleInput["doseWindows"] | null;
}

/** The entry without its empty fields: the write schema takes no `null`. */
export function withoutEmpty(entry: {
  [K in keyof ScheduleInput]: ScheduleInput[K] | null;
}): ScheduleInput {
  return Object.fromEntries(
    Object.entries(entry).filter(([, value]) => value != null),
  ) as ScheduleInput;
}

export function scheduleInputFrom(row: StoredSchedule): ScheduleInput {
  const { daysOfWeek, intervalWeeks } = parseScheduleRecurrence(row.daysOfWeek);
  return withoutEmpty({
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    label: row.label,
    dose: row.dose,
    unitsPerDose: row.unitsPerDose,
    daysOfWeek,
    intervalWeeks,
    timesOfDay:
      row.timesOfDay && row.timesOfDay.length > 0
        ? row.timesOfDay
        : [row.windowStart],
    reminderGraceMinutes: row.reminderGraceMinutes,
    rrule: row.rrule,
    rollingIntervalDays: row.rollingIntervalDays,
    scheduleType: row.scheduleType as ScheduleInput["scheduleType"] | null,
    cyclicOnWeeks: row.cyclicOnWeeks,
    cyclicOffWeeks: row.cyclicOffWeeks,
    doseWindows: row.doseWindows,
  } satisfies Record<keyof ScheduleInput, unknown>);
}
