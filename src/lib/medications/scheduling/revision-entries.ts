/**
 * What a client reads of an archived schedule phase: one summary per archived
 * row, with its times and its rhythm. The list, the create and the correct
 * answer of `/api/medications/{id}/schedule-revisions` all go through here.
 *
 * The rhythm keeps the names and the encoding of `MedicationSchedule`, so a
 * client words a past plan with the code it words the current one with. The
 * windows and the grace stay server-side; they are no rhythm.
 *
 * Read off `canonicalSchedulesFromRevision`, the reading the dose engine
 * scores the phase by, so what is shown and what was expected cannot differ:
 * an old row without times gets its window start here as it does there.
 */
import { RRule } from "rrule";

import {
  parseScheduleRecurrence,
  serializeScheduleRecurrence,
} from "@/lib/medication-schedule";
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import {
  canonicalSchedulesFromRevision,
  type ScheduleRevisionEntry,
} from "@/lib/medications/scheduling/schedule-eras";

export interface RevisionEntrySummary {
  timesOfDay: string[];
  label: string | null;
  dose: string | null;
  scheduleType: string;
  rrule: string | null;
  rollingIntervalDays: number | null;
  daysOfWeek: string | null;
  cyclicOnWeeks: number | null;
  cyclicOffWeeks: number | null;
  /**
   * The archive holds a rhythm nobody can read. Without this flag every field
   * null would say "every day", and a weekly medication whose rule was damaged
   * would be shown as a daily one.
   */
  rhythmUnreadable: boolean;
}

const WEEKDAYS = /^(?:i[1-4];)?(?:[0-6](?:,[0-6])*)?$/;

/** `value` when it is a whole number from `min` on, else null. */
function wholeFrom(value: number | null, min: number): number | null {
  return value !== null && Number.isInteger(value) && value >= min
    ? value
    : null;
}

/** Whether the engine can expand the rule; one it cannot gives no dose at all. */
function readableRule(rule: string): boolean {
  if (!/(?:^|;)FREQ=/.test(rule)) return false;
  try {
    RRule.fromString(`RRULE:${rule}`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether the archived row carries a rhythm that is lost on the reader, in the
 * order the rhythm is read in: PRN has none, then the rolling interval, the
 * rule, the weekdays.
 */
function rhythmUnreadable(raw: unknown, schedule: CanonicalSchedule): boolean {
  if (typeof raw !== "object" || raw === null) return true;
  const stored = raw as Record<string, unknown>;
  if (
    stored.scheduleType != null &&
    stored.scheduleType !== schedule.scheduleType
  )
    return true;
  if (schedule.scheduleType === "PRN") return false;
  if (
    schedule.scheduleType === "CYCLIC" &&
    (wholeFrom(schedule.cyclicOnWeeks, 1) === null ||
      wholeFrom(schedule.cyclicOffWeeks, 0) === null)
  )
    return true;
  if (schedule.rollingIntervalDays !== null)
    return wholeFrom(schedule.rollingIntervalDays, 1) === null;
  if (schedule.rrule !== null) return !readableRule(schedule.rrule);
  return (
    stored.rollingIntervalDays != null ||
    stored.rrule != null ||
    (stored.daysOfWeek != null &&
      !(
        typeof stored.daysOfWeek === "string" &&
        WEEKDAYS.test(stored.daysOfWeek)
      ))
  );
}

/**
 * One summary per archived row. A damaged payload is an empty list and a
 * damaged row a flagged one, so one bad row never fails the read.
 */
export function summariseRevisionEntries(
  payload: unknown,
): RevisionEntrySummary[] {
  if (!Array.isArray(payload)) return [];
  return canonicalSchedulesFromRevision({ id: "", payload }).map(
    (schedule, i) => {
      const raw: unknown = payload[i];
      const e = (raw ?? {}) as Partial<ScheduleRevisionEntry>;
      const cyclic = schedule.scheduleType === "CYCLIC";
      return {
        // Without times of its own a row is due at its window start, whatever
        // its rhythm (`effectiveTimesOfDay` in the engine).
        timesOfDay:
          schedule.timesOfDay.length > 0 || schedule.scheduleType === "PRN"
            ? schedule.timesOfDay
            : [schedule.windowStart],
        label: typeof e.label === "string" ? e.label : null,
        dose: typeof e.dose === "string" ? e.dose : null,
        scheduleType: schedule.scheduleType,
        // Handed on as stored: a client that does not know a part of the rule
        // can say so, which it could not about a null.
        rrule: schedule.rrule || null,
        rollingIntervalDays: wholeFrom(schedule.rollingIntervalDays, 1),
        daysOfWeek:
          schedule.daysOfWeek !== null && WEEKDAYS.test(schedule.daysOfWeek)
            ? serializeScheduleRecurrence(
                parseScheduleRecurrence(schedule.daysOfWeek),
              )
            : null,
        cyclicOnWeeks: cyclic ? wholeFrom(schedule.cyclicOnWeeks, 1) : null,
        cyclicOffWeeks: cyclic ? wholeFrom(schedule.cyclicOffWeeks, 0) : null,
        rhythmUnreadable: rhythmUnreadable(raw, schedule),
      };
    },
  );
}
