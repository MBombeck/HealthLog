/**
 * Which line of the plan each new schedule row goes on from.
 *
 * An edit deletes the schedule rows and writes new ones, so their ids say
 * nothing about a dose recorded before it. The new row of the same line takes
 * the old one's line id over (`scheduling/plan-line.ts`). Which line is the
 * same one is the answer the plan's history gives already (`planned-doses.ts`);
 * each old line goes on in one new row at most. A line taken as needed has no
 * planned dose to compare and goes on where there is exactly one on each side.
 */
import { lineOf } from "@/lib/medications/scheduling/plan-line";
import { plannedDosesOf } from "@/lib/medications/scheduling/planned-doses";
import {
  canonicalSchedulesFromRevision,
  type ScheduleRevisionEntry,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  buildCanonicalSchedule,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";

/** The line id of each new entry, in its order; null for a new line. */
export function carryLines(
  previousRows: readonly WorkerScheduleRow[],
  entries: readonly ScheduleRevisionEntry[],
): (string | null)[] {
  const before = previousRows.map(buildCanonicalSchedule);
  const after = canonicalSchedulesFromRevision({
    id: "next",
    payload: entries,
  });
  const [, doses = []] = plannedDosesOf([
    { from: new Date(0), schedules: before },
    { from: new Date(0), schedules: after },
  ]);
  const asNeeded = (s: { scheduleType: string }) => s.scheduleType === "PRN";
  const [oldPrn, ...moreOld] = before.filter(asNeeded);
  const isOnlyPrn = moreOld.length === 0 && after.filter(asNeeded).length === 1;
  const gone = new Set<string>();
  return after.map((schedule) => {
    const candidates = asNeeded(schedule)
      ? isOnlyPrn && oldPrn
        ? [oldPrn.id]
        : []
      : doses
          .filter((dose) => dose.scheduleId === schedule.id)
          .flatMap((dose) => dose.previous?.scheduleId ?? []);
    const from = candidates.find((id) => !gone.has(id));
    if (from === undefined) return null;
    gone.add(from);
    return lineOf(previousRows.find((row) => row.id === from)!) ?? null;
  });
}
