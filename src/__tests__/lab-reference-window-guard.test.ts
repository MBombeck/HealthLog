/**
 * Structural guard: a reading is judged against the window the shared resolver
 * (`resolveLabReading`) resolves, never against
 * the band stamped onto the row when it was written.
 *
 * `LabResult.referenceLow` / `referenceHigh` are a write-time copy of the
 * marker's band. The marker's bounds are editable, so a surface that reads the
 * copy shows a different window than the labs page for the same reading. The
 * health card, the doctor report, the lab-change card, the MCP lab trajectory
 * and the lipid score each did. Four rules close the class:
 *
 *  1. A file that selects `referenceLow` off a lab row also calls
 *     `resolveLabReading`, or is a write path listed below.
 *  2. `resolveEffectiveReferenceRange` (the precedence step under the
 *     resolver) is called only where the catalog band handed to it is the
 *     marker's, listed below with the reason.
 *  3. `resolveLabFields` names the marker's unit, and an older row's number can
 *     be stored in another, so no further file calls it. A new reader takes the
 *     number and its unit from `resolveLabReading`.
 *  4. A caller of `resolveLabReading`, or of the lab DTOs built on it, loads
 *     the person's own units: through `withMarkerUnits`, or with the marker
 *     itself (`units: { select }`). `LAB_READING_SELECT` leaves them out, and
 *     without them a reading the factor would convert keeps its own unit on
 *     that surface.
 *
 * Limit: a read without a `select` (whole row) is not seen by rule 1, nor is
 * a file that selects `LAB_READING_SELECT` and then reads `referenceLow` off
 * the row directly instead of through `resolveLabReading`.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

/** Files that select the stamped band to write or carry it, not to judge. */
const STAMP_WRITERS: Record<string, string> = {
  "lib/labs/biomarker-merge.ts":
    "Moves readings between markers and restamps the band.",
  "lib/labs/marker-unit-change.ts":
    "Converts the band with the reading when the marker's unit changes.",
  "lib/jobs/lab-biomarker-backfill.ts":
    "Links unlinked readings to a marker; the band seeds the new marker.",
};

/** Callers of the precedence step, each handing it the marker's band. */
const PRECEDENCE_CALLERS: Record<string, string> = {
  "lib/labs/reference-range.ts": "The implementation.",
  "lib/labs/serialise.ts": "resolveLabFields itself.",
  "lib/insights/labs-changes.ts":
    "Pure; its route fills referenceLow/High from resolveLabReading.",
};

/** The resolver that names a unit without the number has no reader left. */
const FIELD_RESOLVER_CALLERS = ["lib/labs/serialise.ts"];

/** Builds the DTO of a row it has just written in the marker's unit. */
const WRITES_IN_MARKER_UNIT = ["app/api/labs/ocr/commit/route.ts"];

const SELECTS_STAMPED_BAND = /\breferenceLow\s*:\s*true\b/;
const CALLS_RESOLVER = /\bresolveLab(?:Fields|Reading)\s*\(/;
const CALLS_FIELD_RESOLVER = /\bresolveLabFields\s*\(/;
const CALLS_READING_RESOLVER =
  /\b(?:resolveLabReading|serialiseLabResult(?:Detail)?)\s*\(/;
const LOADS_MARKER_UNITS = /\bwithMarkerUnits\s*\(|\bunits:\s*\{\s*select\b/;
const CALLS_PRECEDENCE = /\bresolveEffectiveReferenceRange\s*\(/;

function productionFiles(): string[] {
  return walkSourceFiles(SRC, { floor: 3000 }).filter(
    (file) =>
      !file.startsWith("generated/") &&
      !file.includes("__tests__/") &&
      !/\.test\.tsx?$/.test(file),
  );
}

describe("one lab reference window", () => {
  it("the matchers fire", () => {
    expect(
      SELECTS_STAMPED_BAND.test("select: { referenceLow:  true, value: true }"),
    ).toBe(true);
    expect(SELECTS_STAMPED_BAND.test("referenceLow: range.low")).toBe(false);
    expect(
      CALLS_PRECEDENCE.test("resolveEffectiveReferenceRange(\n  r.low"),
    ).toBe(true);
    expect(CALLS_RESOLVER.test("resolveLabFields(r, r.biomarker)")).toBe(true);
    expect(CALLS_RESOLVER.test("resolveLabReading(r, r.biomarker)")).toBe(true);
    expect(CALLS_FIELD_RESOLVER.test("resolveLabReading(r, m)")).toBe(false);
  });

  it("every file that reads the stamped band resolves the window", () => {
    const files = productionFiles();
    const selecting = files.filter((file) =>
      SELECTS_STAMPED_BAND.test(stripComments(readSourceText(join(SRC, file)))),
    );
    // The sweep read the real tree: the shared select itself matches.
    expect(selecting).toContain("lib/labs/serialise.ts");
    expect(selecting.length).toBeGreaterThanOrEqual(5);
    const offenders = selecting.filter(
      (file) =>
        !(file in STAMP_WRITERS) &&
        !CALLS_RESOLVER.test(stripComments(readSourceText(join(SRC, file)))),
    );
    expect(offenders).toEqual([]);
    // A listed writer that no longer selects the band leaves the list.
    expect(
      Object.keys(STAMP_WRITERS).filter((file) => !selecting.includes(file)),
    ).toEqual([]);
  });

  it("the precedence step is called only with the marker's band", () => {
    const callers = productionFiles().filter((file) =>
      CALLS_PRECEDENCE.test(stripComments(readSourceText(join(SRC, file)))),
    );
    expect(callers.length).toBeGreaterThan(0);
    expect(callers.filter((file) => !(file in PRECEDENCE_CALLERS))).toEqual([]);
    // A listed caller that no longer calls it leaves the list.
    expect(
      Object.keys(PRECEDENCE_CALLERS).filter((file) => !callers.includes(file)),
    ).toEqual([]);
  });

  it("no further file names the marker's unit without the number", () => {
    const callers = productionFiles().filter((file) =>
      CALLS_FIELD_RESOLVER.test(stripComments(readSourceText(join(SRC, file)))),
    );
    expect(callers).toEqual(FIELD_RESOLVER_CALLERS);
  });

  it("every file that resolves readings loads the marker's own units", () => {
    const callers = productionFiles().filter(
      (file) =>
        file !== "lib/labs/serialise.ts" &&
        !WRITES_IN_MARKER_UNIT.includes(file) &&
        CALLS_READING_RESOLVER.test(
          stripComments(readSourceText(join(SRC, file))),
        ),
    );
    expect(callers).toContain("lib/health-cards/issue.ts");
    expect(callers.length).toBeGreaterThanOrEqual(14);
    expect(
      callers.filter(
        (file) =>
          !LOADS_MARKER_UNITS.test(
            stripComments(readSourceText(join(SRC, file))),
          ),
      ),
    ).toEqual([]);
  });
});
