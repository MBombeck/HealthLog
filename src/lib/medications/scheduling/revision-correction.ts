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
import { editableTimesMax } from "@/lib/medications/scheduling/revision-times";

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
    // The form asks for times only; what a dose took is not recorded.
    unitsPerDose: undefined,
    reminderGraceMinutes: null,
  });
}

/**
 * The corrected payload, or null when `times` cannot be applied: more of them
 * than the phase takes (`editableTimesMax`). `times` left out, or equal to the times the phase shows, changes no row.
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

  if (times.length > editableTimesMax(shown, options)) return null;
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
