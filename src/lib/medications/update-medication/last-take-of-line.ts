/**
 * The last take of a dose through the changes of its plan, or its dose still
 * open, and the rhythm of its time.
 *
 * A change finds the dose just taken on a slot of the plan it replaces. After a
 * second change that plan can be two back: counted from the last dose, by
 * mistake put on Mondays, and a minute later on Fridays. The take belongs to
 * the plan of its own time, and that one's rhythm decides about the first date
 * of the new plan.
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { buildMedicationDayBands } from "@/lib/medications/scheduling/attribute-intake";
import {
  clockAt,
  plannedDosesOf,
  type PlannedDose,
} from "@/lib/medications/scheduling/planned-doses";
import type { RecurrenceContext } from "@/lib/medications/scheduling/recurrence";
import { isOnOwnTime } from "@/lib/medications/scheduling/rows-before-change";
import { rhythmOf } from "@/lib/medications/scheduling/same-dose";
import {
  erasOfPlan,
  type ScheduleEra,
} from "@/lib/medications/scheduling/schedule-eras";
import type { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import { buildCanonicalSchedule } from "@/lib/medications/scheduling/worker-helpers";

type Loaded = NonNullable<Awaited<ReturnType<typeof loadAttributeMedication>>>;

/** The dose in every stretch of the plan, the one in force first. */
function lineOf({ medication }: Loaded, dose: PlannedDose) {
  const eras = erasOfPlan(
    medication.scheduleRevisions ?? [],
    medication.schedules.map(buildCanonicalSchedule),
  );
  const doses = plannedDosesOf(eras);
  const line: Array<{ era: (typeof eras)[number]; dose: PlannedDose }> = [];
  let at = doses
    .at(-1)
    ?.find((d) => d.scheduleId === dose.scheduleId && d.clock === dose.clock);
  for (let i = eras.length - 1; at; at = at.previous, i--) {
    line.push({ era: eras[i]!, dose: at });
  }
  return { eras, doses, line };
}

const rhythmIn = (
  { era, dose }: { era: ScheduleEra; dose: PlannedDose },
  since: Date,
  ctx: RecurrenceContext,
) => ({
  days: rhythmOf(
    era.schedules.find((s) => s.id === dose.scheduleId)!,
    dose.clock,
    since,
    ctx,
  ),
  isCounted: dose.rolling,
});

export function lastTakeOfLine(
  loaded: Loaded,
  rows: readonly MedicationIntakeEvent[],
  dose: PlannedDose,
  ctx: RecurrenceContext,
): {
  row: MedicationIntakeEvent;
  takenAt: Date;
  old: { days: number; isCounted: boolean };
} | null {
  const { medication } = loaded;
  const { eras, doses, line } = lineOf(loaded, dose);
  const isOnlyOne = eras.every(
    ({ schedules }, i) => schedules.length <= 1 && doses[i]!.length <= 1,
  );
  const isOfLine = (row: MedicationIntakeEvent): boolean => {
    if (isOnlyOne) return true;
    const clock = clockAt(row.scheduledFor, ctx.timeZone);
    const isOfAnother = doses
      .flat()
      .some((d) => d.clock === clock && !line.some((l) => l.dose === d));
    return line.some(({ dose: d }) =>
      d.rolling
        ? medication.rollingPlans
            ?.get(d.scheduleId)
            ?.takes.some((take) => +take === +row.takenAt!)
        : d.clock === clock && !isOfAnother,
    );
  };
  const last = rows
    .filter((row) => row.takenAt !== null && !row.skipped)
    // An extra dose was for none.
    .filter((row) => row.attributionSource !== "USER_PIN" || !isOnOwnTime(row))
    .filter(isOfLine)
    .sort((a, b) => +b.takenAt! - +a.takenAt!)[0];
  if (!last) return null;
  const takenAt = last.takenAt!;
  const then = line.find(({ era }) => era.from <= takenAt) ?? line.at(-1);
  return then
    ? { row: last, takenAt, old: rhythmIn(then, takenAt, ctx) }
    : null;
}

/** The dose of an earlier plan still asked for: no change since moved it. */
export function openDoseOfLine(
  loaded: Loaded,
  dose: PlannedDose,
  ctx: RecurrenceContext,
  now: Date,
  isAnswered: (slot: Date) => boolean,
): { at: Date; old: { days: number; isCounted: boolean } } | null {
  const { medication, lastIntakeAt } = loaded;
  const { eras, doses, line } = lineOf(loaded, dose);
  const open = buildMedicationDayBands({
    medication,
    userTz: ctx.timeZone,
    around: now,
    now,
    lastIntakeAt,
    intakeInstants: [],
    includeOpenRollingOccurrence: true,
  }).bands.filter(
    ({ at, overdueEnd }) => at <= now && overdueEnd > now && !isAnswered(at),
  );
  for (const then of line.slice(1)) {
    const { clock } = then.dose;
    const isShared = doses[eras.indexOf(then.era)]!.some(
      (other) => other !== then.dose && other.clock === clock,
    );
    const at = open.findLast(
      (band) =>
        band.at >= then.era.from &&
        band.at <= then.era.to &&
        clockAt(band.at, ctx.timeZone) === clock,
    )?.at;
    if (at && !isShared) return { at, old: rhythmIn(then, at, ctx) };
  }
  return null;
}
