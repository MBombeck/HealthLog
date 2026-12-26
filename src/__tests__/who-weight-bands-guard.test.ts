/**
 * The adult WHO weight and BMI cut-offs grade a record only where
 * `whoWeightBandsApply` says they do: not on a child's record (under 18, or a
 * managed record with no date of birth, since no band here knows a child's
 * age), and not in a pregnancy or its postpartum weeks.
 *
 * The rule used to live in the targets route alone. Every other surface asked
 * the classifiers directly, so the same child's record read "no category" on
 * the BMI page and "Underweight" on the insights tile, a red band on the
 * dashboard chart, a warning in the overview, an adult category in the doctor
 * report and an adult band in the assistant's grounding. Each reader now asks
 * the one rule (`whoWeightBandsApply`, or a resolver over it:
 * `whoWeightBandsFor`, `whoWeightBandsDayTest`, `weightTargetFor`).
 *
 * This freezes the readers: a file that names a WHO weight or BMI band, its
 * category, or its chart bands either asks the rule or is listed below with
 * the reason it need not. The listing is frozen in both directions. What the
 * matcher cannot see: a classifier under a new name, or the cut-offs typed
 * out again (the chart constants were two such copies; the second test below
 * keeps them out of the components).
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "@/__tests__/helpers/source-files";

const CLASSIFIER =
  /\b(classifyBMI|classifyBmi|bmiCategory|getWeightRange|buildWeightRangeFromHeight|buildWhoBmiBands|getBmiClassificationKey|generateAlertSpecs)\(/;
const RULE =
  /\b(whoWeightBandsApply|whoWeightBandsFor|whoWeightBandsDayTest|weightTargetFor)\(/;

const NEED_NOT_ASK: Readonly<Record<string, string>> = {
  "lib/analytics/classifications.ts":
    "defines the classifiers and the rule itself",
  "lib/analytics/value-bands.ts": "defines the WHO band geometry",
  "lib/analytics/effective-range.ts":
    "defines the default weight range; its WHO default reaches a record only through a reader listed here",
  "lib/analytics/health-alerts.ts":
    "defines the alerts; the overview hands them a BMI only where the rule grades it",
  "lib/doctor-report-pdf/clinical-summary.ts":
    "defines the report's BMI key; collect.ts leaves the report's BMI null where the rule does not grade it",
  "lib/doctor-report-pdf/measurements-charts-section.ts":
    "prints the report's BMI, which collect.ts leaves null where the rule does not grade it",
  "lib/targets/vitals-builder.ts":
    "takes `whoWeightBands` from build-response.ts, which asks `weightTargetFor`",
  "lib/dashboard/bands.ts":
    "takes `weightFraming` from the snapshot, which asks `weightTargetFor`; the client fallback passes none",
  "lib/gamification/health-green-days.ts":
    "takes `bmiGraded` from achievements-result.ts, which asks `whoWeightBandsDayTest`",
  "hooks/use-record-height.ts":
    "draws the BMI bands only where the targets route names a BMI range, which it does through the rule",
  "app/insights/weight/weight-band.ts":
    "draws the WHO band only where the targets route names one, which it does through the rule",
};

const files = readSourceFolder("src", {
  floor: 1000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__/") &&
    !/\.test\.tsx?$/.test(rel),
});

describe("WHO weight and BMI bands grade only where the rule says", () => {
  const readers = files.filter(([, text]) => CLASSIFIER.test(text));

  it("finds the readers at all", () => {
    expect(readers.length).toBeGreaterThanOrEqual(14);
  });

  it("every reader asks the rule, or says why it need not", () => {
    const silent = readers
      .filter(([rel, text]) => !RULE.test(text) && !(rel in NEED_NOT_ASK))
      .map(([rel]) => rel);
    expect(
      silent,
      "these files grade weight or BMI on the WHO cut-offs without asking whoWeightBandsApply",
    ).toEqual([]);
  });

  it("lists no exemption that no longer reads a classifier", () => {
    const stale = Object.keys(NEED_NOT_ASK).filter(
      (rel) => !readers.some(([path]) => path === rel),
    );
    expect(stale).toEqual([]);
  });

  it("keeps the WHO BMI cut-offs out of the components", () => {
    // The BMI chart bands were typed out twice, in the dashboard tile and on
    // the BMI page; each drew them whatever the record. They live once now,
    // in `buildWhoBmiBands`, behind `useRecordHeight`.
    const copies = files
      .filter(
        ([rel, text]) =>
          rel.endsWith(".tsx") &&
          /\b24\.9\b/.test(text) &&
          /\b29\.9\b/.test(text),
      )
      .map(([rel]) => rel);
    expect(copies).toEqual([]);
  });
});
