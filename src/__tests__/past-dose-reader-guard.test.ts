/**
 * A past day has the dose of that day, never the medication's own.
 *
 * `Medication.dose` is today's. A reader that falls back to it rewrites every
 * earlier intake with each step up (#2366): the day view did, for intakes, for
 * the start and for the running entry. The one answer is
 * `src/lib/medications/dose-on-day.ts`.
 *
 * Three habits are held here:
 *
 *   - `x ?? medication.dose` (or `||`), anywhere. The amount written with a
 *     dose falls back to the history or to nothing.
 *   - Taking the last entry of the dose steps for "the dose". That is wrong
 *     for an earlier day and for a step planned ahead.
 *   - Naming a medication's own dose in a file about a past day, other than as
 *     the own dose the history is asked with.
 *
 * The limit: it reads the usual names (`medication`, `med`, `m`, `row`,
 * `doseChanges`), not every one.
 */
import { describe, expect, it } from "vitest";

import {
  readSourceFolder,
  stripComments,
} from "@/__tests__/helpers/source-files";

const OWN = String.raw`(?:[\w$]+\??\.)*(?:medication|med|m|row)\??\.dose\b(?![-.\w])`;
const FALLBACK_RE = new RegExp(String.raw`(?:\?\?|\|\|)\s*${OWN}`);
const LAST_STEP_RE =
  /\b(?:dose|sorted)?[cC]hanges(?:\[[^\]]*\blength\s*-\s*1\s*\]|\.at\(\s*-1\s*\))/;

/** Folders about past days, with the lookups that may name an own dose. */
const PAST_DAY = /^lib\/(?:day|bp-home-week|doctor-report)\//;
const OWN_RE = new RegExp(String.raw`(?<![\w."'\`-])${OWN}`, "g");
const LOOKUP_RE = new RegExp(
  String.raw`\b(?:dosesOf|doseHistory)\([^()]*,\s*${OWN}\s*,?\s*\)`,
  "g",
);

/** Files of those folders that read an own dose otherwise, and why. */
const PAST_DAY_OWN: Record<string, string> = {
  "lib/bp-home-week/report.ts":
    "Only while the row has not changed since the week.",
  "lib/bp-home-week/report-lines.ts": "Words the report's row, no medication.",
  "lib/doctor-report/medications.ts":
    "Handed to the history, unless a step after the report's last day is on record.",
  "lib/doctor-report/medication-lines.ts":
    "Words the report's row, no medication.",
};

const FILES = readSourceFolder("src", {
  floor: 1000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__/") &&
    !/\.test\.tsx?$/.test(rel),
}).map(([rel, text]) => [rel, stripComments(text)] as const);

const matching = (test: (text: string, rel: string) => boolean) =>
  FILES.filter(([rel, text]) => test(text, rel))
    .map(([rel]) => rel)
    .sort();

describe("a past day has the dose of that day", () => {
  it("recognises what it is about", () => {
    for (const line of [
      "meta: intake.doseTaken ?? intake.medication.dose,",
      "namedDose(doseThatDay.get(med.id) ?? med.dose)",
      "event.doseTaken || row.medication?.dose",
    ]) {
      expect(FALLBACK_RE.test(line)).toBe(true);
    }
    expect(FALLBACK_RE.test("schedule.dose ?? null")).toBe(false);
    for (const line of [
      "med.doseChanges[med.doseChanges.length - 1]",
      "doseChanges.at(-1)",
    ]) {
      expect(LAST_STEP_RE.test(line)).toBe(true);
    }
  });

  it("never falls back to the medication's own dose", () => {
    expect(matching((text) => FALLBACK_RE.test(text))).toEqual([]);
  });

  it("asks the history for the step, not the end of the list", () => {
    expect(matching((text) => LAST_STEP_RE.test(text))).toEqual([]);
  });

  it("names an own dose for a past day only where the history has none", () => {
    const readers = matching((text, rel) => {
      if (!PAST_DAY.test(rel)) return false;
      return (text.replace(LOOKUP_RE, "").match(OWN_RE) ?? []).length > 0;
    });
    expect(readers).toEqual(Object.keys(PAST_DAY_OWN).sort());
    const records = FILES.find(([rel]) => rel === "lib/day/records.ts")![1];
    expect(records.match(LOOKUP_RE)?.length).toBe(4);
  });
});
