/**
 * A dose of fixed days left open when its plan began to count from the last
 * one: 08:00 on Wednesdays, changed at noon to every three days at 18:00. The
 * new plan's first dose is the same one. Once it is due or taken the old one is
 * gone, or both stayed open and both were reminded, two tablets for one. Until
 * then the old one is asked for at its own time. So it is with the open dose of a
 * plan counted from the last one that stood on fixed days in between.
 */
import type { ComplianceMedicationContext } from "@/lib/analytics/compliance/types";
import type { SlotBand } from "@/lib/medications/scheduling/attribution";
import type { HistoryIntake } from "@/lib/medications/scheduling/dose-history";
import {
  clockAt,
  plannedDosesOf,
} from "@/lib/medications/scheduling/planned-doses";
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import type { RollingPlans } from "@/lib/medications/scheduling/rolling-plan-takes";
import { erasOfPlan } from "@/lib/medications/scheduling/schedule-eras";
import { userDayKey } from "@/lib/tz/format";

/** Whether the plan a slot of fixed days went over to has its dose instead. */
export function replacedByRollingDose(
  plan: Pick<
    ComplianceMedicationContext,
    "scheduleRevisions" | "oneShot" | "timeZone"
  >,
  schedules: readonly CanonicalSchedule[],
  {
    endOf,
    intakes,
    rollingPlans,
    due,
  }: {
    /** When the plan was changed. */
    endOf: (scheduleId: string) => Date | undefined;
    intakes: readonly HistoryIntake[];
    rollingPlans: RollingPlans | undefined;
    /** The open doses counted from the last one whose time has come. */
    due: () => readonly SlotBand[];
  },
): (slot: SlotBand) => boolean {
  const heirs = new Map<string, string>();
  const revisions = plan.scheduleRevisions ?? [];
  const eras =
    revisions.length > 0 && schedules.some((s) => s.rollingIntervalDays)
      ? erasOfPlan(revisions, schedules, { oneShot: plan.oneShot })
      : [];
  for (const dose of plannedDosesOf(eras).flat()) {
    let last = dose;
    while (last.next) last = last.next;
    // Counted all along, it is the new plan's at once (`expected-ledger.ts`).
    const isCountedOn = dose.rolling && (!dose.next || dose.next.rolling);
    if (!isCountedOn && last.rolling) {
      heirs.set(`${dose.scheduleId} ${dose.clock}`, last.scheduleId);
    }
  }
  /** The doses of the plan taken or skipped; an extra one answers none. */
  const answersOf = (id: string): HistoryIntake[] => {
    const own = rollingPlans?.get(id);
    const has = (of: readonly Date[] | undefined, at: Date) =>
      !own || of?.some((instant) => +instant === +at) === true;
    return intakes.filter((i) =>
      i.takenAt
        ? !(i.pinned && +i.takenAt === +i.scheduledFor) &&
          has(own?.takes, i.takenAt)
        : i.skipped && !i.autoMissed && has(own?.skipped, i.scheduledFor),
    );
  };
  return (slot) => {
    const id = slot.scheduleId ?? "";
    const heir = heirs.get(`${id} ${clockAt(slot.at, plan.timeZone)}`);
    const changedAt = endOf(id);
    if (!heir || !changedAt || slot.overdueEnd <= changedAt) return false;
    // Of a later day than it could still be taken, the old one was missed.
    const day = userDayKey(slot.at, plan.timeZone);
    const isInTime = (at: Date) =>
      at <= slot.overdueEnd || userDayKey(at, plan.timeZone) === day;
    return (
      due().some(({ scheduleId, at }) => scheduleId === heir && isInTime(at)) ||
      answersOf(heir).some(
        ({ takenAt, scheduledFor }) =>
          (takenAt ?? scheduledFor) > changedAt &&
          (isInTime(scheduledFor) || (takenAt !== null && isInTime(takenAt))),
      )
    );
  };
}
