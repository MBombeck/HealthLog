/**
 * A medication without the plans counted from the last dose, and without what
 * they were before a change of rhythm or time: their doses are read from the
 * takes. Left in alone, the plan before had an open dose of its own beside the
 * new one's, and a tablet entered after the change was filed on a day it was
 * never due.
 */
import {
  erasOfPlan,
  rollingSince,
  type ScheduleRevisionLike,
} from "@/lib/medications/scheduling/schedule-eras";
import {
  buildCanonicalSchedule,
  type WorkerScheduleRow,
} from "@/lib/medications/scheduling/worker-helpers";

export function withoutCountedPlans<
  M extends {
    schedules: readonly WorkerScheduleRow[];
    scheduleRevisions?: readonly ScheduleRevisionLike[];
  },
>(medication: M): M {
  const { schedules, scheduleRevisions: revisions } = medication;
  const since = rollingSince(
    erasOfPlan(revisions ?? [], schedules.map(buildCanonicalSchedule)),
  );
  return {
    ...medication,
    schedules: schedules.filter((s) => s.rollingIntervalDays === null),
    scheduleRevisions: revisions?.map((revision) => ({
      ...revision,
      payload: Array.isArray(revision.payload)
        ? revision.payload.filter(
            (_, i) => since.get(`rev:${revision.id}:${i}`) !== "rolling",
          )
        : revision.payload,
    })),
  };
}
