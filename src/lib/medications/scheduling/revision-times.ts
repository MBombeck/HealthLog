/**
 * How many dose times a correction may set on an archived schedule phase. One
 * rule for the server, which refuses more, and for the dialog, which offers no
 * more. No server import, so the dialog can read it.
 */
import type { RevisionEntrySummary } from "@/lib/medications/scheduling/revision-entries";

/** Dose times one schedule row can hold. */
const REVISION_TIMES_MAX = 8;

/** The times cannot be changed on this phase, only its period. */
export const REVISION_TIMES_NOT_EDITABLE =
  "medications.scheduleRevision.timesNotEditable";

/**
 * The most times a phase of these rows can take; 0 leaves its times alone and
 * corrects the period only. Times belong to one row, so a phase of several
 * rows keeps its own, as does an as-needed one; a rolling and a one-time plan
 * have a single time. A phase without a row takes the times as a daily one.
 */
export function editableTimesMax(
  entries:
    | Pick<RevisionEntrySummary, "scheduleType" | "rollingIntervalDays">[]
    | undefined,
  options?: { oneShot?: boolean },
): number {
  if (!entries || entries.length === 0) return REVISION_TIMES_MAX;
  const [row] = entries;
  if (entries.length > 1 || row.scheduleType === "PRN") return 0;
  return row.rollingIntervalDays !== null || options?.oneShot
    ? 1
    : REVISION_TIMES_MAX;
}
