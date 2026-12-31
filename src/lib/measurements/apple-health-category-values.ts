import { ownValue } from "@/lib/own-key";

/**
 * The names Apple writes into a category `<Record>`'s `value` in `export.xml`,
 * with the integer HealthKit hands the iPhone app for the same sample.
 *
 * Covers the mapped events and states whose value says something
 * (`HKCategoryValues.h`). A type whose only value is
 * `HKCategoryValueNotApplicable` needs no entry: the sample itself is the
 * event.
 */
const CATEGORY_VALUE_CODEPOINTS: Readonly<Record<string, number>> = {
  HKCategoryValueNotApplicable: 0,
  HKCategoryValueAppleWalkingSteadinessEventInitialLow: 1,
  HKCategoryValueAppleWalkingSteadinessEventInitialVeryLow: 2,
  HKCategoryValueAppleWalkingSteadinessEventRepeatLow: 3,
  HKCategoryValueAppleWalkingSteadinessEventRepeatVeryLow: 4,
  HKCategoryValueLowCardioFitnessEventLowFitness: 1,
  HKCategoryValueMenopausalStateMenopause: 1,
  HKCategoryValueMenopausalStatePerimenopause: 2,
  HKCategoryValueMenopausalStateNone: 3,
  HKCategoryValueVaginalBleedingUnspecified: 1,
  HKCategoryValueVaginalBleedingLight: 2,
  HKCategoryValueVaginalBleedingMedium: 3,
  HKCategoryValueVaginalBleedingHeavy: 4,
  HKCategoryValueVaginalBleedingNone: 5,
};

/** The codepoint of an exported category value; undefined when it names none. */
export function categoryCodepoint(
  rawValue: string | undefined,
): number | undefined {
  if (rawValue === undefined) return undefined;
  if (/^\d+$/.test(rawValue)) return Number(rawValue);
  return ownValue(CATEGORY_VALUE_CODEPOINTS, rawValue);
}
