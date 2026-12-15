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
 *   - every Health Connect writer is built with an explicit origin.
 *
 * `tests/integration/import-person-deletion.test.ts` proves each path
 * against a real Postgres. Mood entries, lab results and clinical records an
 * import brought are another family: a deletion of those holds on every
 * import (their own guards and tests).
 */
import { describe, expect, it } from "vitest";
import { globSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";

const ROOT = process.cwd();

const IMPORT_CODE = [
  "src/lib/import/**/*.ts",
  "src/lib/measurements/import-*.ts",
  "src/lib/fit/**/*.ts",
];

const WRITES_MEASUREMENTS =
  /\bmeasurement\s*\.\s*(?:update|updateMany|upsert|create|createMany|createManyAndReturn)\s*\(|\binsertNewMeasurementRows\s*\(|\breconcileExternalMeasurements?(?:InChunks)?\s*\(/;

const READS_THE_RULE =
  /\b(?:importRevives|revivalColumns)\s*\(|\borigin\s*:\s*(?:FILE_IMPORT|this\.origin|"file-import")/;

const WRITERS = [
  "src/lib/import/csv-write.ts",
  "src/lib/import/file-import/write-measurements.ts",
  "src/lib/import/health-connect/sink.ts",
  "src/lib/import/json/measurements.ts",
  "src/lib/measurements/import-apple-health-export-writer.ts",
  "src/lib/measurements/import-unchanged-rows.ts",
];

function sources(patterns: string[]): Array<{ file: string; text: string }> {
  return [...new Set(patterns.flatMap((p) => globSync(p, { cwd: ROOT })))]
    .filter((file) => !file.includes(`${sep}__tests__${sep}`))
    .filter((file) => !file.endsWith(".test.ts"))
    .map((file) => ({
      file: file.split(sep).join("/"),
      text: readFileSync(join(ROOT, file), "utf8"),
    }));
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

  it("every Health Connect writer names its origin", () => {
    const built = sources(["src/**/*.ts"]).flatMap(({ file, text }) =>
      [...text.matchAll(/new\s+HealthConnectSink\s*\(([^;]*?)\)/g)].map(
        (m) => ({ file, args: m[1]! }),
      ),
    );
    expect(built.length).toBeGreaterThan(0);
    expect(
      built
        .filter(({ args }) => !/"(?:sync|file-import)"\s*,?\s*$/.test(args))
        .map((b) => b.file),
    ).toEqual([]);
  });
});
