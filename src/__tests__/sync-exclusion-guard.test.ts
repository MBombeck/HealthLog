/**
 * Every synced measurement write answers to the person's sync exclusions
 * (#1814).
 *
 * The person can switch a metric off for one integration, or ignore a date
 * range of it, and the promise is that the sync drops those readings before
 * they are stored. That holds while every path that writes a synced reading
 * runs it through `withoutExcludedReadings` (`src/lib/sync-exclusions/
 * filter.ts`): the reconciler and the bulk insert under it do, for every
 * caller, and the few provider writers that write on their own call it
 * themselves.
 *
 * So every file under `src/lib` and `src/app` that inserts a measurement row
 * either goes through the helper (or the reconciler, which does), or is
 * listed here with the reason it is not a sync. The matcher tolerates
 * whitespace and asserts a floor, so an empty match set fails.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const ROOT = process.cwd();

const INSERT =
  /\.\s*measurement\s*\.\s*(create|createMany|createManyAndReturn|upsert)\s*\(/;

const EXEMPT: Readonly<Record<string, string>> = {
  "src/lib/insights/score-row.ts":
    "the server's own computed scores, not an integration's readings",
  "src/lib/mental-health/score-projection.ts":
    "the server's projection of a questionnaire score",
  "src/lib/mcp/writes.ts": "the person's own entry through the assistant",
  "src/lib/measurements/create-from-telegram.ts":
    "the person's own reply to a reminder",
  "src/lib/measurements/create/create-readings.ts":
    "a reading entered by hand or posted singly; the rules cover the sync paths",
  "src/lib/import/csv-write.ts":
    "the person's own file import, not an integration",
  "src/lib/import/json/measurements.ts":
    "the person's own file import, not an integration",
  "src/lib/export/measurements-restore.ts":
    "a restore writes back the account's own rows",
  "src/lib/measurements/consolidate-daily-mean.ts":
    "folds stored rows, each already through the rules on its way in",
  "src/lib/measurements/consolidate-legacy-steps.ts":
    "folds stored rows, each already through the rules on its way in",
  "src/lib/measurements/drain-per-sample-cumulative.ts":
    "folds stored rows, each already through the rules on its way in",
  "src/lib/measurements/dense-intraday-retention.ts":
    "folds stored rows, each already through the rules on its way in",
};

function insertingFiles(): string[] {
  const out: string[] = [];
  for (const dir of ["src/lib", "src/app"]) {
    for (const rel of walkSourceFiles(join(ROOT, dir), { floor: 200 })) {
      if (/(^|\/)__tests__\//.test(rel) || /\.test\.tsx?$/.test(rel)) continue;
      const path = `${dir}/${rel}`;
      if (INSERT.test(stripComments(readSourceText(join(ROOT, path))))) {
        out.push(path);
      }
    }
  }
  return out.sort();
}

describe("sync exclusions", () => {
  const files = insertingFiles();

  it("finds the measurement write paths at all", () => {
    expect(files.length).toBeGreaterThanOrEqual(15);
  });

  it.each(files.filter((f) => !(f in EXEMPT)))(
    "%s drops the readings the person keeps out",
    (file) => {
      const source = stripComments(readSourceText(join(ROOT, file)));
      expect(source).toMatch(
        /\bwithoutExcludedReadings\s*\(|\breconcileExternalMeasurements?\s*\(/,
      );
    },
  );

  it("filters in the reconciler and the bulk insert", () => {
    for (const file of [
      "src/lib/measurements/reconcile-external-measurement.ts",
      "src/lib/export/measurement-bulk-insert.ts",
    ]) {
      expect(stripComments(readSourceText(join(ROOT, file))), file).toMatch(
        /\bwithoutExcludedReadings\s*\(/,
      );
    }
  });

  it("lists no exemption that inserts nothing", () => {
    for (const file of Object.keys(EXEMPT)) {
      expect(files, file).toContain(file);
    }
  });
});
