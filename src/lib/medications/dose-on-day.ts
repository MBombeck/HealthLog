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
}

export interface DoseHistory<T extends DoseStep> {
  /** No step has begun yet, so the record knows of no change. */
  isEmpty: boolean;
  /** The step in effect on a calendar day (`YYYY-MM-DD`), else null. */
  on(day: string): T | null;
  /** The step in effect on the local day of an instant, else null. */
  at(instant: Date): T | null;
  /** The dose text of a day; `own` only where {@link isEmpty}. */
  textOn(day: string, own?: string | null): string | null;
}

/** "7.5 mg", the way the stored dose texts are written. */
export function doseStepText(step: DoseStep): string {
  return `${step.doseValue} ${step.doseUnit}`;
}

export function doseHistory<T extends DoseStep>(
  steps: readonly T[],
  timeZone: string,
  now: Date = new Date(),
): DoseHistory<T> {
  const dated = steps
    .map((step) => ({ step, from: new Date(step.effectiveFrom) }))
    .filter(({ from }) => !Number.isNaN(from.getTime()))
    .map((s) => ({ ...s, day: statedOrInstantDayKey(s.from, timeZone) }))
    .sort(
      (a, b) =>
        a.day.localeCompare(b.day) || a.from.getTime() - b.from.getTime(),
    );
  const on = (day: string) => dated.findLast((s) => s.day <= day)?.step ?? null;
  const isEmpty = on(userDayKey(now, timeZone)) === null;
  return {
    isEmpty,
    on,
    at: (instant) => on(userDayKey(instant, timeZone)),
    textOn(day, own = null) {
      const step = on(day);
      if (step) return doseStepText(step);
      return isEmpty ? own : null;
    },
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
    (s) => `${s.dose || ""}|${s.unitsPerDose ? Number(s.unitsPerDose) : ""}`,
  );
  return new Set(amounts).size > 1;
}
