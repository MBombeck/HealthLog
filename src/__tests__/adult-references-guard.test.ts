/**
 * The adult reference values grade a record only from 18 on, decided by one
 * rule (`adultReferencesApply`, or `publishedRangeApplies` over it). Weight
 * and BMI have their own, stricter reading of it, frozen in
 * `who-weight-bands-guard.test.ts`.
 *
 * A reader that names an adult category or range either asks the rule or is
 * listed with the reason it need not. The list is frozen in both directions.
 * What the matcher cannot see: a classifier under a new name, or the numbers
 * typed out again.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "@/__tests__/helpers/source-files";

const ADULT_ONLY =
  /\b(classifyBP|bpCategory|getBpClassificationKey|classifyBodyFat|classifySteps|classifySleepDuration|getStepsRange|getSleepDurationRange|getBodyFatTargetRange|classifyReference|referenceBandSentence)\(|\bBP_HYPERTENSION_FROM\b/;
const RULE = /\b(adultReferencesApply|publishedRangeApplies)\(/;

const NEED_NOT_ASK: Readonly<Record<string, string>> = {
  "lib/analytics/classifications.ts": "defines the classifiers",
  "lib/analytics/value-bands.ts": "defines the body-fat range",
  "lib/reference-ranges.ts": "defines the reference table",
  "lib/analytics/health-alerts.ts":
    "defines the alerts; the overview hands them a mean only where the rule grades it",
  "lib/doctor-report-pdf/clinical-summary.ts": "defines the report's class key",
  "lib/doctor-report-pdf/measurements-charts-section.ts":
    "draws the class only where the report's `adultReferences` allows it, which collect.ts sets by the rule",
  "lib/ai/prompts/bp-anchors.ts": "words the adult ladder",
  "lib/ai/prompts/guideline-targets.ts":
    "static text that tells the model to use none of it under 18",
};

describe("adult reference values ask the one age rule", () => {
  const readers = readSourceFolder("src", {
    floor: 1000,
    include: (rel) =>
      !rel.startsWith("generated/") &&
      !rel.includes("__tests__/") &&
      !/\.test\.tsx?$/.test(rel),
  }).filter(([, text]) => ADULT_ONLY.test(text));

  it("finds the readers at all", () => {
    expect(readers.length).toBeGreaterThanOrEqual(12);
  });

  it("every reader asks the rule, or says why it need not", () => {
    expect(
      readers
        .filter(([rel, text]) => !RULE.test(text) && !(rel in NEED_NOT_ASK))
        .map(([rel]) => rel),
    ).toEqual([]);
  });

  it("lists no exemption that is no longer a reader", () => {
    expect(
      Object.keys(NEED_NOT_ASK).filter(
        (rel) => !readers.some(([path]) => path === rel),
      ),
    ).toEqual([]);
  });
});
