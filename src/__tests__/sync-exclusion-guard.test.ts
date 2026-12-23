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
 *
 * A record stored beside a measurement (a companion, such as the screen-time
 * day row with its app names) follows its lead reading through the same
 * rules: `SYNC_EXCLUSION_COMPANIONS` names each one, and every file that
 * inserts one filters too, and a range hidden later takes its rows along
 * (`HIDE_COMPANION` in the service). A person deleting one figure is not
 * such a path: the deletion can be undone, and while it stands the day rule
 * keeps the row out of the view and the backup files. A model that links to a measurement row is a
 * companion or is listed below with the reason it is not; that catches a new
 * companion with a `measurementId`. One without such a link has to be added
 * to the map by hand, which is this guard's limit.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { SYNC_EXCLUSION_COMPANIONS } from "@/lib/sync-exclusions/filter";

import {
  readSource,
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
  "src/lib/sleep/rating.ts":
    "the person's own rating of a night, never an integration's reading",
  "src/lib/measurements/create-from-telegram.ts":
    "the person's own reply to a reminder",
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

/** Companion writers that are not a sync, with the reason. */
const COMPANION_EXEMPT: Readonly<Record<string, string>> = {
  "src/lib/export/screen-time-backup.ts":
    "a restore writes back the account's own rows",
};

/** Models linked to a measurement row that are not companions, with the reason. */
const LINKED_NOT_COMPANION: Readonly<Record<string, string>> = {
  PersonalRecord:
    "derived from stored readings, each already through the rules on its way in",
  EcgRecording:
    "the Withings sync drops an excluded recording before writing it and its reading (`sync-ecg.ts`); an Apple Health recording has no metric a rule can name",
};

const FILTERS =
  /\bwithoutExcludedReadings\s*\(|\breconcileExternalMeasurements?\s*\(/;

function insertingFiles(pattern: RegExp = INSERT): string[] {
  const out: string[] = [];
  for (const dir of ["src/lib", "src/app"]) {
    for (const rel of walkSourceFiles(join(ROOT, dir), { floor: 200 })) {
      if (/(^|\/)__tests__\//.test(rel) || /\.test\.tsx?$/.test(rel)) continue;
      const path = `${dir}/${rel}`;
      if (pattern.test(stripComments(readSourceText(join(ROOT, path))))) {
        out.push(path);
      }
    }
  }
  return out.sort();
}

function companionInsert(model: string): RegExp {
  return new RegExp(
    `\\.\\s*${model}\\s*\\.\\s*(create|createMany|createManyAndReturn|upsert)\\s*\\(`,
  );
}

/** Prisma models with a relation field to `Measurement`. */
function modelsLinkedToMeasurement(): string[] {
  const schema = readSourceText(join(ROOT, "prisma/schema.prisma"));
  const out: string[] = [];
  for (const block of schema.split(/^model /m).slice(1)) {
    const name = /^(\w+)/.exec(block)![1]!;
    const body = block.slice(0, block.indexOf("\n}"));
    if (
      name !== "Measurement" &&
      /^\s+\w+\s+Measurement\??\s+@relation/m.test(body)
    ) {
      out.push(name);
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
      expect(source).toMatch(FILTERS);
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

describe("sync exclusions on companion records", () => {
  const companions = Object.keys(SYNC_EXCLUSION_COMPANIONS);
  const writers = companions.flatMap((model) =>
    insertingFiles(companionInsert(model)).map((file) => ({ model, file })),
  );

  it("finds a writer for every companion", () => {
    expect(companions.length).toBeGreaterThanOrEqual(1);
    for (const model of companions) {
      expect(
        writers.filter((w) => w.model === model).length,
        model,
      ).toBeGreaterThanOrEqual(1);
    }
  });

  it.each(
    writers
      .filter((w) => !(w.file in COMPANION_EXEMPT))
      .map((w) => [w.model, w.file]),
  )("%s in %s follows its lead reading through the rules", (_model, file) => {
    expect(stripComments(readSourceText(join(ROOT, file)))).toMatch(FILTERS);
  });

  it("takes every companion along when a range hides its lead reading", () => {
    const service = stripComments(
      readSource("src/lib/sync-exclusions/service.ts", "HIDE_COMPANION"),
    );
    const table = /const HIDE_COMPANION[\s\S]*?\n\};/.exec(service)?.[0] ?? "";
    expect(table).not.toBe("");
    for (const model of companions) {
      expect(table, model).toMatch(new RegExp(`\\b${model}\\s*:`));
    }
  });

  it("lists no companion exemption that inserts nothing", () => {
    for (const file of Object.keys(COMPANION_EXEMPT)) {
      expect(
        writers.map((w) => w.file),
        file,
      ).toContain(file);
    }
  });

  it("knows every model linked to a measurement row", () => {
    const linked = modelsLinkedToMeasurement();
    expect(linked.length).toBeGreaterThanOrEqual(1);
    const known = new Set(
      [...companions, ...Object.keys(LINKED_NOT_COMPANION)].map((m) =>
        m.toLowerCase(),
      ),
    );
    for (const model of linked) {
      expect(known.has(model.toLowerCase()), model).toBe(true);
    }
  });
});
