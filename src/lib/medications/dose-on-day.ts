/**
 * The dose a medication had on a past day: the one resolution from its dose
 * history (`MedicationDoseChange`) to the step that applied.
 *
 * `Medication.dose` is today's dose. Read for an earlier day it rewrites the
 * past with every step up (#2366), so a reader of a past day asks here:
 *
 *   - A step counts from its calendar day on, the whole day. The clients ask
 *     for a day and store whatever time it was then, so a dose taken in the
 *     morning belongs to the step entered that evening.
 *   - Two steps on one day: the later one.
 *   - A day before the first step: unknown. The history began later than the
 *     medication, and no dose is better than a wrong one.
 *   - A step dated ahead counts from its day, not before.
 *   - Editing the medication's dose writes no step. Where it names another
 *     amount than the last step that has begun, the dose changed at some
 *     point since and nobody wrote down when: from that step on the dose is
 *     unknown. The steps before it stand.
 *   - The other way round, a step recorded on a phone leaves the medication's
 *     dose alone. A step both recorded after that dose was last set and in
 *     effect no earlier than that day is the newer word of the two, so it
 *     stands. An old step uploaded late is not. When the dose was set is read
 *     from the audit log (`dose-set-at.ts`). In doubt no dose is named, today
 *     either.
 *   - Without a step that has begun, nothing on record says the dose ever was
 *     another. A medication is then named with its own (`textOn`); a single
 *     dose is not.
 *
 * What was written with a dose (`doseTaken`) goes before all of this, and a
 * dose still to be recorded has its plan (`scheduling/slot-dose.ts`).
 *
 * Pure and client-safe.
 */
import { statedOrInstantDayKey } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

/** The columns of a dose step, as a row or as the API sends it. */
export interface DoseStep {
  effectiveFrom: Date | string;
  doseValue: number;
  doseUnit: string;
  /** When it was recorded; without it the step never counts as the newer. */
  createdAt?: Date;
}

/** The medication's own dose, and what is known of when it was set. */
export interface OwnDose {
  dose: string | null;
  /** The write that set it, where one is on record. */
  doseSetAt: Date | null;
  /** Nothing has set it after this instant. */
  doseStoodSince: Date;
}

export interface DoseHistory<T extends DoseStep> {
  /** The step in effect on a calendar day (`YYYY-MM-DD`), else null. */
  on(day: string): T | null;
  /** The step in effect on the local day of an instant, else null. */
  at(instant: Date): T | null;
  /** The dose text the history has for a day, else null. */
  recordedOn(day: string): string | null;
  /**
   * The dose to name the medication with on a day: the recorded one, else the
   * medication's own where no step has begun, and today when it is known to
   * be newer than the last step.
   */
  textOn(day: string): string | null;
}

/** "7.5 mg", the way the stored dose texts are written. */
export function doseStepText(step: DoseStep): string {
  return `${step.doseValue} ${step.doseUnit}`;
}

/** Grams, milligrams and micrograms in milligrams. */
const IN_MG: Record<string, number> = {
  g: 1000,
  mg: 1,
  mcg: 0.001,
  ug: 0.001,
  "\u00b5g": 0.001,
  "\u03bcg": 0.001,
};

/**
 * Whether the medication's own dose names another amount than the step. Only
 * amounts of one kind compare: "1 pen" beside a step of 5 mg says nothing.
 */
function disagrees(step: DoseStep, own: string | null): boolean {
  const read = /^\s*(\d+(?:[.,]\d+)?)\s*(\D.*?)\s*$/.exec(own ?? "");
  if (!read) return false;
  const amount = (value: number, unit: string) => {
    const key = unit.trim().toLowerCase();
    const mg = IN_MG[key];
    return mg ? { value: value * mg, unit: "mg" } : { value, unit: key };
  };
  const a = amount(Number(read[1]!.replace(",", ".")), read[2]!);
  const b = amount(step.doseValue, step.doseUnit);
  return a.unit === b.unit && Math.abs(a.value - b.value) > 1e-6 * b.value;
}

/** The steps with their calendar days, in order; unreadable dates left out. */
function byDay<T extends DoseStep>(steps: readonly T[], timeZone: string) {
  return steps
    .map((step) => ({ step, from: new Date(step.effectiveFrom) }))
    .filter(({ from }) => !Number.isNaN(from.getTime()))
    .map((s) => ({ ...s, day: statedOrInstantDayKey(s.from, timeZone) }))
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) || a.from.getTime() - b.from.getTime(),
    );
}

/**
 * Whether the last step that has begun names another amount than the
 * medication, and is not known to be newer than a dose that stood `since`.
 */
export function isOutdated(
  steps: readonly DoseStep[],
  timeZone: string,
  dose: string | null,
  since: Date,
  now: Date,
): boolean {
  const today = userDayKey(now, timeZone);
  const latest = byDay(steps, timeZone).findLast((s) => s.day <= today);
  if (!latest || !disagrees(latest.step, dose)) return false;
  const recorded = latest.step.createdAt;
  return !(
    recorded &&
    recorded > since &&
    latest.day >= userDayKey(since, timeZone)
  );
}

/** `own` is the medication; null where the caller must not ask its dose. */
export function doseHistory<T extends DoseStep>(
  steps: readonly T[],
  timeZone: string,
  own: OwnDose | null,
  now: Date = new Date(),
): DoseHistory<T> {
  const dated = byDay(steps, timeZone);
  const today = userDayKey(now, timeZone);
  const lastOn = (day: string) =>
    dated.findLast((s) => s.day <= day)?.step ?? null;
  const latest = lastOn(today);
  const ownDose = own?.dose ?? null;
  const outdated =
    own !== null &&
    isOutdated(steps, timeZone, own.dose, own.doseStoodSince, now);
  const on = (day: string) => {
    const step = lastOn(day);
    return outdated && step === latest ? null : step;
  };
  const recordedOn = (day: string) => {
    const step = on(day);
    return step && doseStepText(step);
  };
  return {
    on,
    at: (instant) => on(userDayKey(instant, timeZone)),
    recordedOn,
    textOn: (day) =>
      recordedOn(day) ??
      (latest === null || (day >= today && own?.doseSetAt) ? ownDose : null),
  };
}

/**
 * Whether the plans of a medication take different amounts (one tablet in the
 * morning, two at night). Its dose history has one dose for all of them, so
 * it does not say what a single dose was.
 */
export function plansDiffer(
  schedules: readonly {
    dose?: string | null;
    unitsPerDose?: { toString(): string } | number | null;
  }[],
): boolean {
  const amounts = schedules.map(
    (s) => `${s.dose || ""}|${Number(s.unitsPerDose) || 1}`,
  );
  return new Set(amounts).size > 1;
}
