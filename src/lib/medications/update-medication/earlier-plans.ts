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
import {
  daysApart,
  isSameDose,
  REACH_DAYS,
  rhythmOf,
  rhythmThatDecides,
} from "@/lib/medications/scheduling/same-dose";
import {
  erasOfPlan,
  type ScheduleEra,
} from "@/lib/medications/scheduling/schedule-eras";
import type { loadAttributeMedication } from "@/lib/medications/scheduling/slot-upsert";
import { buildCanonicalSchedule } from "@/lib/medications/scheduling/worker-helpers";
import { getUserTodayBounds } from "@/lib/tz/local-day";

const DAY_MS = 24 * 60 * 60 * 1000;

type Loaded = NonNullable<Awaited<ReturnType<typeof loadAttributeMedication>>>;

/** The dose in every stretch of the plan, the one in force first. */
export function lineOf({ medication }: Loaded, dose: PlannedDose) {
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

export const rhythmIn = (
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

function lastTakeOfLine(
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
    // On a slot of the line, also of a plan counted from the last dose that was
    // over when its open dose was taken; or counted as a take of that plan.
    return line.some(
      ({ dose: d }) =>
        (d.clock === clock && !isOfAnother) ||
        medication.rollingPlans
          ?.get(d.scheduleId)
          ?.takes.some((take) => +take === +row.takenAt!),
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
  // None where it was taken as needed, before the line began.
  const then = line.find(({ era }) => era.from <= takenAt);
  return then
    ? { row: last, takenAt, old: rhythmIn(then, takenAt, ctx) }
    : null;
}

/** The dose of an earlier plan still asked for: no change since moved it. */
function openDoseOfLine(
  { loaded, ctx, now, isLeftOpen }: Lookup,
  dose: PlannedDose,
): { at: Date; old: { days: number; isCounted: boolean } } | null {
  const { eras, doses, line } = lineOf(loaded, dose);
  const open = buildMedicationDayBands({
    medication: loaded.medication,
    userTz: ctx.timeZone,
    around: now,
    now,
    lastIntakeAt: loaded.lastIntakeAt,
    intakeInstants: [],
    includeOpenRollingOccurrence: true,
  }).bands.filter(({ at }) => at <= now && isLeftOpen(at));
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

/** What is known of the medication at the change. */
export interface Lookup {
  loaded: Loaded;
  rows: readonly MedicationIntakeEvent[];
  ctx: RecurrenceContext;
  now: Date;
  recordOf: (slot: Date) => MedicationIntakeEvent | undefined;
  isLeftOpen: (slot: Date) => boolean;
  /** The slots of the new plan for the dose. */
  newSlots: (dose: PlannedDose, from: Date, to: Date) => Date[];
}

/** The last take of the line, where the first new date is still its dose. */
export function earlierTake(
  { loaded, rows, ctx, now, recordOf }: Lookup,
  dose: PlannedDose,
  { to, days, near }: { to: Date; days: number; near: readonly Date[] },
): { from: Date; to: Date; row: MedicationIntakeEvent } | undefined {
  const last = lastTakeOfLine(loaded, rows, dose, ctx);
  // Missed or due since then: that one is over.
  const isDueSince = near.some(
    (slot) => last && slot > last.takenAt && slot <= now && !recordOf(slot),
  );
  if (!last || isDueSince) return undefined;
  const { row, takenAt: at, old } = last;
  const rhythm = rhythmThatDecides(old, days);
  const userTz = ctx.timeZone;
  // Of fixed days it is also the dose of its slot's day, taken the day before.
  const isItsDay = [at, ...(old.isCounted ? [] : [row.scheduledFor])].some(
    (day) => daysApart(to, day, userTz) === 0,
  );
  return isItsDay || isSameDose({ at, to, rhythm, userTz })
    ? { from: row.scheduledFor, to, row }
    : undefined;
}

/** The dose an earlier plan left open, by the same rule or on the same day. */
export function earlierOpen(
  lookup: Lookup,
  dose: PlannedDose,
  { days }: { days: number },
): { from: Date; to: Date } | undefined {
  const found = openDoseOfLine(lookup, dose);
  if (!found) return undefined;
  const { at: from, old } = found;
  const { now, newSlots } = lookup;
  const userTz = lookup.ctx.timeZone;
  const { start, end } = getUserTodayBounds(now, userTz);
  const isToday = daysApart(from, now, userTz) === 0;
  const [today] = newSlots(dose, old.isCounted ? now : start, end);
  if (today && (old.isCounted || isToday)) return { from, to: today };
  const reach = new Date(+now + REACH_DAYS * DAY_MS);
  const [first] = newSlots(dose, now, reach);
  const rhythm = rhythmThatDecides(old, days);
  return first && isSameDose({ at: from, to: first, rhythm, userTz })
    ? { from, to: first }
    : undefined;
}
