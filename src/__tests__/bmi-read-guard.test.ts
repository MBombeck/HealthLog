/**
 * BMI is computed from weight and height; the value a scale stored answers
 * only for a profile without a height (`lib/measurements/bmi-read.ts`, #1976).
 *
 * The app followed that rule while the Coach and the MCP reads handed on the
 * `BODY_MASS_INDEX` rows, so an assistant quoted a BMI the BMI page does not
 * show. A reader that fetches a measurement type it was given, in the folders
 * that answer a model, resolves the type through `storedSeriesFor` or
 * `storedTypesFor`, or is listed here with the reason BMI cannot reach it.
 * The list is frozen in both directions. What the matcher cannot see: a
 * reader under a new name.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "@/__tests__/helpers/source-files";

const READER =
  /\b(prisma\.measurement\.(?:find|aggregate|group|count)\w*|readDailySeries|readLiveBuckets|readCanonicalRollupBuckets|readNewestRowsPerType|readDayMeanSeries|readWindowSeries|readDayRange|countLiveReadings|readLatestEver|readLatestCanonical|buildCoachReadStrip|resolveDayReadings)\(/;
const RULE = /\b(storedSeriesFor|storedTypesFor|withBmiSeries|reportBmi)\(/;
const FOLDERS = [
  "lib/ai/",
  "lib/mcp/",
  "lib/day/",
  "lib/doctor-report/",
  "lib/medications/efficacy/",
];

const BMI_CANNOT_REACH: Readonly<Record<string, string>> = {
  "lib/ai/coach/context-reminders.ts":
    "asks whether a reading was logged, for the cues' own types, and hands on no value",
  "lib/ai/coach/snapshot-blocks/snapshot-reads.ts":
    "reads glucose and sleep stages by name",
  "lib/day/scores.ts": "reads the stored score types by name",
  "lib/mcp/tools/search.ts":
    "asks for the presence of the clinical and discovery signals; BMI is neither",
  "lib/mcp/writes.ts": "reads back the reading it is asked to write",
};

const files = readSourceFolder("src", {
  floor: 300,
  include: (rel) =>
    FOLDERS.some((folder) => rel.startsWith(folder)) &&
    !rel.includes("__tests__/") &&
    !/\.test\.tsx?$/.test(rel),
});

describe("a model reads one BMI", () => {
  const readers = files.filter(([, text]) => READER.test(text));

  it("finds the readers at all", () => {
    expect(readers.length).toBeGreaterThanOrEqual(8);
  });

  it("every reader asks which series answers for BMI, or says why it need not", () => {
    const silent = readers
      .filter(([rel, text]) => !RULE.test(text) && !(rel in BMI_CANNOT_REACH))
      .map(([rel]) => rel);
    expect(silent).toEqual([]);
  });

  it("lists no exemption that no longer applies", () => {
    const stale = Object.keys(BMI_CANNOT_REACH).filter((rel) => {
      const reader = readers.find(([path]) => path === rel);
      return !reader || RULE.test(reader[1]);
    });
    expect(stale).toEqual([]);
  });
});
