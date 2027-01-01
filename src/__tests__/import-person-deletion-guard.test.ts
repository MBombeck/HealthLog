/**
 * One rule decides whether a write brings back a reading the person deleted:
 * `personDeletionHolds` (`src/lib/sync/tombstone-repost.ts`). A sync never
 * does; a file the person imports on purpose does, for the readings and
 * workouts it holds. It held on only part of the import paths: the same
 * export brought back deleted workouts and step totals but not deleted pulse
 * or weight readings, because each path passed its origin by hand or not at
 * all.
 *
 * Frozen here:
 *   - every import file that writes measurements reads the rule
 *     (`importRevives`, `revivalColumns`, or an origin it hands to the
 *     reconciler or the workout tombstones), and a new such file fails until
 *     it is listed;
 *   - every reconciler call in those files names its origin;
 *   - every Health Connect writer is built with an explicit origin, and an
 *     export a folder read queues in the background is a sync, never a file
 *     the person imported.
 *
 * `tests/integration/import-person-deletion.test.ts` proves each path
 * against a real Postgres. Mood entries, lab results and clinical records an
 * import brought are another family: a deletion of those holds on every
 * import (their own guards and tests).
 */
import { describe, expect, it } from "vitest";

import { HEALTH_CONNECT_STAGED_IMPORT } from "@/lib/import/health-connect/queue-staged";

import { readSource, readSourceFolder } from "./helpers/source-files";

const notATest = (rel: string) =>
  !/(^|\/)__tests__\//.test(rel) && !rel.endsWith(".test.ts");

/** The import code: folder, floor, and which of its files count. */
const IMPORT_CODE: ReadonlyArray<
  readonly [string, number, (rel: string) => boolean]
> = [
  ["src/lib/import", 60, notATest],
  ["src/lib/measurements", 5, (rel) => /^import-[^/]*\.ts$/.test(rel)],
  ["src/lib/fit", 3, notATest],
];

const WRITES_MEASUREMENTS =
  /\bmeasurement\s*\.\s*(?:update|updateMany|upsert|create|createMany|createManyAndReturn)\s*\(|\binsertNewMeasurementRows\s*\(|\breconcileExternalMeasurements?(?:InChunks)?\s*\(/;

const READS_THE_RULE =
  /\b(?:importRevives|revivalColumns)\s*\(|\borigin\s*:\s*(?:FILE_IMPORT|(?:this|writer)\.origin|"file-import")/;

const WRITERS = [
  "src/lib/import/csv-write.ts",
  "src/lib/import/fhir-bundle/own-match.ts",
  "src/lib/import/file-import/write-measurements.ts",
  "src/lib/import/health-connect/day-total-rows.ts",
  "src/lib/import/health-connect/sink.ts",
  "src/lib/import/health-connect/sleep-nights.ts",
  "src/lib/import/json/measurements.ts",
  "src/lib/measurements/import-apple-health-export-writer.ts",
  "src/lib/measurements/import-unchanged-rows.ts",
];

function sources(
  folders: ReadonlyArray<readonly [string, number, (rel: string) => boolean]>,
): Array<{ file: string; text: string }> {
  return folders.flatMap(([dir, floor, include]) =>
    readSourceFolder(dir, { floor, include }).map(([rel, text]) => ({
      file: `${dir}/${rel}`,
      text,
    })),
  );
}

describe("a person's deletion on the import paths", () => {
  it("every import file that writes measurements reads the rule", () => {
    const writers = sources(IMPORT_CODE).filter(({ text }) =>
      WRITES_MEASUREMENTS.test(text),
    );
    expect(writers.map((w) => w.file).sort()).toEqual(WRITERS);
    const blind = writers
      .filter(({ text }) => !READS_THE_RULE.test(text))
      .map((w) => w.file);
    expect(blind).toEqual([]);
  });

  it("every reconciler call on an import path names its origin", () => {
    const calls: string[] = [];
    const blind: string[] = [];
    for (const { file, text } of sources(IMPORT_CODE)) {
      for (const m of text.matchAll(
        /\breconcileExternalMeasurements?(?:InChunks)?\s*\(/g,
      )) {
        // The call's arguments, up to the closing parenthesis of the call.
        let depth = 0;
        let end = m.index + m[0].length - 1;
        for (; end < text.length; end++) {
          if (text[end] === "(") depth++;
          else if (text[end] === ")" && --depth === 0) break;
        }
        const call = text.slice(m.index, end + 1);
        calls.push(file);
        if (!/\borigin\s*:/.test(call)) blind.push(file);
      }
    }
    expect(calls.length).toBeGreaterThan(0);
    expect(blind).toEqual([]);
  });

  it("every Health Connect writer names its origin, and a sync its phone", () => {
    const built = sources([
      ["src/lib", 1000, notATest],
      ["src/app", 500, notATest],
    ]).flatMap(({ file, text }) =>
      [...text.matchAll(/new\s+HealthConnectSink\s*\(([^;]*?)\)/g)].map(
        (m) => ({ file, args: m[1]! }),
      ),
    );
    expect(built.length).toBeGreaterThan(0);
    expect(
      built
        // Without the phone, two of one account overwrite each other's days
        // (`src/lib/health-connect/phone-figures.ts`).
        .filter(
          ({ args }) =>
            !/(?:"file-import"|options\.origin|"sync"\s*,\s*[^\s,][^,]*?)\s*,?\s*$/.test(
              args,
            ),
        )
        .map((b) => b.file),
    ).toEqual([]);
  });

  it("an export a folder read fetched keeps the person's deletions", () => {
    expect(HEALTH_CONNECT_STAGED_IMPORT.origin).toBe("file-import");
    // The one queue function the folder reads call is bound to the other.
    readSource("src/lib/import/health-connect/queue-staged.ts", [
      'const FOLDER_IMPORT = spec("sync")',
      "queueStagedImport(FOLDER_IMPORT, input)",
    ]);
  });
});
