/**
 * A lab reading is named by its marker. Renaming a marker writes the marker
 * only and a merge leaves the printed name on the reading, so a reader that
 * selects `analyte` without the marker keeps showing the old name. Every such
 * select therefore reads the marker beside it, or is named here with why it
 * wants the printed name.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

/** Lines around a selected `analyte` the marker's own select may stand in. */
const REACH = 16;

const PRINTED_NAME_ON_PURPOSE: Record<string, string> = {
  "lib/import/fhir-bundle/import.ts":
    "Compares an import with the readings held, printed name to printed name.",
  "lib/insights/biomarker-status.ts":
    "Reads the readings of one marker it already holds and sets it on each.",
  "lib/jobs/lab-biomarker-backfill.ts":
    "Links readings that have no marker yet, by their printed name.",
  "lib/labs/reading-keys.ts":
    "A reading's identity key is built from what its report printed.",
  "lib/mcp/resources.ts":
    "Reads only readings without a marker; the marked ones are listed by marker.",
  "lib/mcp/tools/search.ts":
    "Known: the assistant's search still lists printed names.",
  "lib/timeline/lab-series.ts": "Loads the markers in a read of their own.",
};

const files = readSourceFolder("src", {
  floor: 3000,
  extensions: [".ts"],
  include: (rel) => /^(app|lib)\//.test(rel) && !rel.includes("__tests__"),
});

/** Files selecting `analyte` somewhere without a marker beside it. */
const offenders = files.flatMap(([rel, text]) => {
  const lines = text.split("\n");
  const bare = lines.some(
    (line, i) =>
      /\banalyte: true\b/.test(line) &&
      !lines
        .slice(Math.max(0, i - REACH), i + REACH)
        .some((near) => /\bbiomarker:/.test(near)),
  );
  return bare ? [rel] : [];
});

describe("lab readings are named by their marker", () => {
  it("finds the selects it is about", () => {
    expect(
      files.filter(([, text]) => /\banalyte: true\b/.test(text)).length,
    ).toBeGreaterThan(10);
  });

  it("selects the marker beside every printed name", () => {
    expect(offenders.sort()).toEqual(
      Object.keys(PRINTED_NAME_ON_PURPOSE).sort(),
    );
  });
});
