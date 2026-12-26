/**
 * The one answer to "how long after its time does a dose stay on time?".
 *
 * The recurrence engine closes an occurrence's on-time window with it, the
 * cadence walk of the compliance cycle closes the open dose with it, and the
 * medication page names the same number in the plan and in the reminder
 * setting. Before this module the engine fell back to the legacy window span
 * or 60 minutes, the cycle walk to 60 and the page to 30, so a schedule
 * without its own value read three ways. `grace-window-single-rule.test.ts`
 * refuses a second fallback.
 *
 * Pure string arithmetic, safe in both bundles.
 */
import { hhmmToMinutesOrNull } from "@/lib/medications/scheduling/hhmm";

/** The fallback when neither the schedule nor its legacy window says. */
export const DEFAULT_GRACE_MINUTES = 60;

/**
 * What the rule reads. A window comes only together with the times of day it
 * spans, so a caller that leaves them out does not compile.
 */
type GraceSchedule = { reminderGraceMinutes?: number | null } & (
  | { windowStart?: undefined; windowEnd?: undefined }
  | {
      windowStart: string | null | undefined;
      windowEnd: string | null | undefined;
      timesOfDay: readonly string[] | null | undefined;
    }
);

/**
 * The schedule's on-time window in minutes:
 *
 *   - `reminderGraceMinutes` when set on the schedule;
 *   - else, for a schedule with one time of day, the legacy
 *     `windowEnd - windowStart` span (an overnight window wraps to the next
 *     day);
 *   - else `DEFAULT_GRACE_MINUTES` (a missing literal, or a single-time
 *     window like "08:00..08:00").
 *
 * With several times of day the window only runs from the first to the last:
 * 08:00 and 20:00 in one row are stored as "08:00..20:00", which says nothing
 * about how long either dose stays on time.
 */
export function effectiveGraceMinutes(schedule: GraceSchedule): number {
  if (
    schedule.reminderGraceMinutes !== null &&
    schedule.reminderGraceMinutes !== undefined
  ) {
    return schedule.reminderGraceMinutes;
  }
  if ("timesOfDay" in schedule && new Set(schedule.timesOfDay ?? []).size > 1) {
    return DEFAULT_GRACE_MINUTES;
  }
  const startMin = hhmmToMinutesOrNull(schedule.windowStart ?? "");
  const endMin = hhmmToMinutesOrNull(schedule.windowEnd ?? "");
  if (startMin === null || endMin === null) return DEFAULT_GRACE_MINUTES;
  let span = endMin - startMin;
  if (span < 0) span += 24 * 60;
  return span === 0 ? DEFAULT_GRACE_MINUTES : span;
}
