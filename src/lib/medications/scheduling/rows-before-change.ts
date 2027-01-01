/**
 * Which recorded doses a plan counted from the last one goes on from when it
 * begins with a change (`rolling-plans.ts`).
 */
import type { CanonicalSchedule } from "@/lib/medications/scheduling/recurrence";
import type { PlannedDose } from "@/lib/medications/scheduling/planned-doses";
import type { PlanRow } from "@/lib/medications/scheduling/rolling-plans";
import type { ScheduleEra } from "@/lib/medications/scheduling/schedule-eras";

const MINUTE_MS = 60_000;

const isAsNeeded = (s: CanonicalSchedule) => s.scheduleType === "PRN";

/** Recorded as an extra dose, for none of the plan. */
export const isExtra = (row: PlanRow) =>
  row.attributionSource === "USER_PIN" &&
  row.takenAt?.getTime() === row.scheduledFor.getTime();

/** Recorded at a moment, not for a slot. */
export function isOnOwnTime(row: PlanRow): boolean {
  const recordedAt = row.takenAt ?? row.updatedAt;
  return (
    recordedAt !== undefined &&
    Math.abs(recordedAt.getTime() - row.scheduledFor.getTime()) <= MINUTE_MS
  );
}

export interface History {
  eras: readonly ScheduleEra[];
  doses: readonly PlannedDose[][];
}

/** What was taken as needed until the stretch `index`, given up for a plan. */
function takenAsNeededBefore(
  index: number,
  answers: readonly { row: PlanRow; at: number }[],
  { eras, doses, clockOf }: History & { clockOf: (at: number) => string },
): PlanRow[] {
  const era = eras[index - 1];
  if (
    !era?.schedules.some(isAsNeeded) ||
    eras[index]!.schedules.some(isAsNeeded)
  ) {
    return [];
  }
  const planned = doses[index - 1]!.map(({ clock }) => clock);
  return answers.flatMap(({ row, at }) =>
    at > era.from.getTime() &&
    at <= era.to.getTime() &&
    isOnOwnTime(row) &&
    !planned.includes(clockOf(row.scheduledFor.getTime()))
      ? [row]
      : [],
  );
}

/**
 * The answers of the fixed dose a plan went over from, oldest first, after
 * those of the plan counted from the last dose it was before that: changed to
 * fixed days by mistake and back at once, it asked for the dose just taken.
 *
 * Two times a day put on one are both that dose, or the morning's was none of
 * it. A plan that was no planned dose before goes on from what was taken as
 * needed, when that was given up for it.
 */
export function rowsBefore(
  dose: PlannedDose | undefined,
  answers: readonly { row: PlanRow; at: number }[],
  lines: readonly { ids: readonly string[]; rows: readonly PlanRow[] }[],
  { eras, doses, clockOf }: History & { clockOf: (at: number) => string },
  index: number,
): PlanRow[] {
  const clocks = new Map<ScheduleEra, string[]>();
  let d = dose?.previous;
  // Since this stretch it is a planned dose.
  let began = index;
  for (; d && !d.rolling; d = d.previous) {
    const { scheduleId } = d;
    const at = doses.findIndex((of) => of.includes(d!));
    began = at;
    const ofPlan = doses[at]!.filter(
      (o) => o === d || (o.scheduleId === scheduleId && !o.next),
    );
    clocks.set(
      eras[at]!,
      ofPlan.map(({ clock }) => clock),
    );
  }
  const asNeeded = d
    ? []
    : takenAsNeededBefore(began, answers, { eras, doses, clockOf });
  if (clocks.size === 0) return asNeeded;
  // Left open by the plan counted from the last dose, and taken by its name
  // once the plan had fixed days: still on that plan's time of day.
  const isOfOrigin = (row: PlanRow): boolean => {
    const slot = row.scheduledFor.getTime();
    const at = eras.findIndex((era) => slot <= era.to.getTime());
    let origin = d;
    let of = doses.findIndex((all) => origin && all.includes(origin));
    for (; origin && of > at; of--) origin = origin.previous;
    const clock = clockOf(slot);
    return (
      of === at &&
      origin?.clock === clock &&
      doses[at]!.every((o) => o === origin || o.clock !== clock)
    );
  };
  const origin = d && lines.find((line) => line.ids.includes(d.scheduleId));
  const since = answers.flatMap(({ row, at }) => {
    const era = eras.find((e) => at <= e.to.getTime());
    // A change moves the dose of its day to the next plan's time.
    const isOfDose =
      era !== undefined &&
      !isExtra(row) &&
      clocks.has(era) &&
      ([...clocks.values()]
        .flat()
        .includes(clockOf(row.scheduledFor.getTime())) ||
        isOfOrigin(row));
    return isOfDose ? [row] : [];
  });
  return [...asNeeded, ...(origin?.rows ?? []), ...since];
}
