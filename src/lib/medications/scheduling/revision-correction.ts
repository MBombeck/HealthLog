/**
 * What a corrected schedule phase is stored with.
 *
 * A correction names a period and, when they change, the dose times. Nothing
 * else about the phase was said to be wrong, so its rhythm, its dose and its
 * label stay as they are archived: moving the start of a weekly phase by a
 * day must not turn it into a daily one and rescore months of adherence.
 */
import {
  toRevisionPayloadEntry,
  type ScheduleRevisionEntry,
} from "@/lib/medications/scheduling/schedule-eras";
import { summariseRevisionEntries } from "@/lib/medications/scheduling/revision-entries";

/** The times cannot be changed on this phase, only its period. */
export const REVISION_TIMES_NOT_EDITABLE =
  "medications.scheduleRevision.timesNotEditable";

/** One daily row at `times` (sorted, unique), window pulled to their min/max. */
export function dailyRevisionEntry(times: string[]): ScheduleRevisionEntry {
  return toRevisionPayloadEntry({
    timesOfDay: times,
    windowStart: times[0],
    windowEnd: times[times.length - 1],
    daysOfWeek: null,
    rrule: "FREQ=DAILY",
    rollingIntervalDays: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
    label: null,
    dose: null,
    reminderGraceMinutes: null,
  });
}

/**
 * The corrected payload, or null when `times` cannot be applied: a phase of
 * several rows (which row a time belongs to is not said), an as-needed row
 * (it has no times), and more than one time on a rolling or one-time plan.
 * `times` left out, or equal to the times the phase shows, changes no row.
 */
export function correctedRevisionPayload(
  payload: unknown,
  times: string[] | undefined,
  options?: { oneShot?: boolean },
): unknown[] | null {
  const rows: unknown[] = Array.isArray(payload) ? payload : [];
  if (times === undefined) return rows;
  if (rows.length === 0) return [dailyRevisionEntry(times)];
  const shown = summariseRevisionEntries(rows);
  const current = [...new Set(shown.flatMap((e) => e.timesOfDay))].sort();
  if (current.join() === times.join()) return rows;

  const [row] = shown;
  const oneTimeOnly = row.rollingIntervalDays !== null || options?.oneShot;
  if (
    rows.length > 1 ||
    row.scheduleType === "PRN" ||
    (oneTimeOnly && times.length > 1)
  )
    return null;
  const archived = (rows[0] ?? {}) as Partial<ScheduleRevisionEntry>;
  const windows = Array.isArray(archived.doseWindows)
    ? archived.doseWindows.filter((w: { timeOfDay?: unknown } | null) =>
        times.includes(String(w?.timeOfDay)),
      )
    : [];
  return [
    {
      ...archived,
      timesOfDay: times,
      windowStart: times[0],
      windowEnd: times[times.length - 1],
      doseWindows: windows.length > 0 ? windows : null,
    },
  ];
}
