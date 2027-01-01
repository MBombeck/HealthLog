/**
 * The readings of a marker that can be compared as numbers.
 *
 * Two numbers of one marker are not always in one unit: a reading whose unit
 * does not convert keeps its own, and one sent without a unit shortly after
 * the marker's changed has none (`unit-moved.ts`). Two of those look alike
 * ("" and "") and still say nothing about each other. So every line, trend,
 * difference and score goes through here, and a new one that does not fails
 * `lab-comparable-readings-guard.test.ts`.
 */
import { sameLabUnit } from "./unit-normalise";

export interface ComparableReading {
  value: number | null;
  unit: string;
  /** `resolveLabReading`'s: nobody knows which unit the number is in. */
  unitMissing: boolean;
}

/** The numbers in `unit`, in the order given; without it, in any known unit. */
export function comparableReadings<T extends ComparableReading>(
  readings: readonly T[],
  unit?: string,
): (T & { value: number })[] {
  return readings.filter(
    (r): r is T & { value: number } =>
      r.value !== null &&
      !r.unitMissing &&
      (unit === undefined || sameLabUnit(r.unit, unit)),
  );
}
