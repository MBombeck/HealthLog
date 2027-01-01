/**
 * Two numbers of one lab marker are not always in one unit, and a number sent
 * without a unit shortly after the marker's changed is in an unknown one. A
 * line, a trend, a difference or a score that only looks at `value` mixes
 * them. `comparableReadings` (`src/lib/labs/comparable.ts`) is the one rule
 * for what may stand side by side. Every file that reads lab numbers uses it
 * or is listed here with the reason it compares none, so a new reader has to
 * decide.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { scanSourceMatches } from "./helpers/source-files";

const SRC = join(__dirname, "..");

const files = (pattern: RegExp, matchFloor: number) =>
  new Set(
    scanSourceMatches(SRC, pattern, {
      fileFloor: 1000,
      matchFloor,
      stripComments: true,
      include: (rel) =>
        !rel.includes("__tests__") &&
        !rel.startsWith("generated/") &&
        !/\.test\.tsx?$/.test(rel),
    }).map((m) => m.file),
  );

/** Readers that set no two numbers of a marker against each other. */
const COMPARES_NOTHING: Record<string, string> = {
  "app/api/biomarkers/[id]/route.ts":
    "the trend goes through labValueOnMarkerScale, which has no answer for a number without a unit",
  "app/api/insights/labs-changes/route.ts":
    "hands the resolved readings to summariseLabChanges",
  "app/api/labs/[id]/route.ts": "one reading",
  "app/api/labs/ocr/commit/route.ts":
    "looks for the same reading, unit and all",
  "app/api/labs/restore/route.ts": "moves deleted readings into the unit",
  "app/api/labs/route.ts": "a list, each reading with its unit",
  "components/labs/lab-form.tsx": "the reading just entered",
  "components/labs/lab-history-list.tsx": "a list, each reading with its unit",
  "components/labs/lab-latest-values.tsx": "a list, each reading with its unit",
  "components/labs/lab-list-rows.tsx":
    "the newest reading; its trend comes from the overview",
  "components/labs/lab-values-list.tsx": "passes the pages to the list",
  "components/labs/source-range-note.tsx": "one reading's own range",
  "components/labs/types.ts": "declares the shape",
  "components/labs/use-ocr-extract.ts":
    "the scanned rows before they are saved",
  "lib/day/labs-part.ts": "a list, each reading with its unit",
  "lib/doctor-report/clinical-records.ts": "a list, each reading with its unit",
  "lib/health-cards/issue.ts": "signs single readings",
  "lib/import/fhir-bundle/import.ts": "looks for a deleted reading",
  "lib/import/fhir-bundle/own-match.ts": "looks for the same reading",
  "lib/jobs/lab-biomarker-backfill.ts": "links older readings to a marker",
  "lib/jobs/lab-document-date-repair.ts": "moves dates",
  "lib/jobs/reaction-line-labs.ts": "one new panel, each value with its unit",
  "lib/labs/biomarker-merge.ts": "converts reading by reading",
  "lib/labs/marker-edit-numbers.ts": "converts a marker's range",
  "lib/labs/marker-unit-change.ts": "converts reading by reading",
  "lib/labs/marker-unit-reconvert.ts": "converts reading by reading",
  "lib/labs/ocr-extract.ts": "looks for the same reading, unit and all",
  "lib/labs/overview.ts":
    "the trend goes through labValueOnMarkerScale, which has no answer for a number without a unit",
  "lib/labs/serialise.ts": "the resolver itself",
  "lib/mcp/prompts.ts": "a list, each reading with its unit",
  "lib/mcp/rich-reads.ts": "a list, each reading with its unit",
  "lib/mcp/tools/get-labs.ts": "a list, each reading with its unit",
  "lib/medications/efficacy/build-efficacy.ts":
    "takes its line from labReadingsOnOneScale",
};

describe("lab numbers stand side by side only through comparableReadings", () => {
  it("every reader of lab numbers compares through it or compares nothing", () => {
    const comparing = files(/\bcomparableReadings\(/g, 10);
    const selecting = files(/\blabResult\s*\.\s*find(?:Many|First)\b/g, 20);
    const withValue = files(/\bvalue: true\b|\bLAB_READING_SELECT\b/g, 20);
    const readers = new Set([
      ...files(
        /\b(?:resolveLabReading|labValueOnMarkerScale|serialiseLabResult(?:Detail)?)\(/g,
        10,
      ),
      ...files(
        /\b(?:LabResultDto|LabHistoryReading|getLabHistory|LabChangeRow)\b/g,
        10,
      ),
      ...files(/\bFROM "?lab_results"?/g, 3),
      ...[...selecting].filter((f) => withValue.has(f)),
    ]);
    const undecided = [...readers].filter(
      (f) => !comparing.has(f) && !(f in COMPARES_NOTHING),
    );
    expect(undecided.sort()).toEqual([]);
    // A reason outlives neither its file nor a move to the shared rule.
    expect(
      Object.keys(COMPARES_NOTHING).filter(
        (f) => !readers.has(f) || comparing.has(f),
      ),
    ).toEqual([]);
  });
});
