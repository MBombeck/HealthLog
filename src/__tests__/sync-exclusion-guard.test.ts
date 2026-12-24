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
 * listed here with the reason it is not a sync. An update that brings a
 * deleted reading back (the revival columns) counts as such a write, so a
 * range the person hid stays hidden when an import posts it again. A helper
 * that writes for a caller which applies the rules first is listed in
 * `DELEGATED` with that caller, and gains no other caller unnoticed. The
 * matchers tolerate whitespace and assert a floor, so an empty match set
 * fails.
 *
 * A record stored beside a measurement (a companion, such as the screen-time
 * day row with its app names) follows its lead reading through the same
 * rules: `SYNC_EXCLUSION_COMPANIONS` names each one, and every file that
 * inserts one filters too, and a range hidden later takes its rows along
 * (`HIDE_COMPANION` in the service). A person deleting one figure is not
 * such a path: the deletion can be undone, and while it stands the day rule
 * keeps the row out of the view and the backup files. A model that links to
 * a measurement row, or carries a metric (a `MeasurementType` column), is a
 * companion or is listed below with the reason it is not; that catches a new
 * companion with a `measurementId` or a `type`. One with neither has to be
 * added to the map by hand, which is this guard's limit.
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

/**
 * An update that brings a deleted reading back is a write of that reading
 * too: a file that updates a measurement and spreads the revival columns
 * (`src/lib/sync/tombstone-repost.ts`) answers to the rules like an insert.
 */
const REVIVAL_UPDATE =
  /\.\s*measurement\s*\.\s*(update|updateMany|upsert)\s*\(/;
const REVIVAL = /\brevivalColumns\s*\(|\bREVIVED_ROW\b/;

/** A caller that tells the bulk insert it already applied the rules. */
const CLAIMS_APPLIED = /\bexclusionsApplied\s*:\s*true\b/;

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
  "src/lib/import/file-import/write-measurements.ts":
    "the person's own file import under `IMPORT`, a source no rule can name",
  "src/lib/export/measurements-restore.ts":
    "a restore writes back the account's own rows",
  "src/lib/measurements/consolidate-daily-mean.ts":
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
  "src/lib/export/intraday-profile-backup.ts":
    "a restore writes back the account's own rows",
  "src/lib/measurements/intraday-cumulative-profile.ts":
    "folds stored rows, each already through the rules on its way in",
};

/**
 * Models linked to a measurement row, or carrying a metric, that are not
 * companions, with the reason.
 */
const NOT_COMPANION: Readonly<Record<string, string>> = {
  PersonalRecord:
    "derived from stored readings, each already through the rules on its way in",
  EcgRecording:
    "the Withings sync drops an excluded recording before writing it and its reading (`sync-ecg.ts`); an Apple Health recording has no metric a rule can name",
  MeasurementRollup:
    "folded from stored readings; the days a hidden range touches are folded again",
  MedicationEfficacyTarget:
    "the person's own choice of a metric to watch, no reading",
  MeasurementReminder: "the person's own reminder, no reading",
  SyncExclusion: "the rule itself",
  HealthKitSkipPeriod:
    "a span of time a provider delivered a metric in, no reading; a metric switched off for the provider ends its span (`healthkit-skip-periods.ts`)",
};

const FILTERS =
  /\bwithoutExcludedReadings\s*\(|\breconcileExternalMeasurements?\s*\(/;

/**
 * A helper that writes for callers which run the rules first: the file, the
 * function that writes, and every file that calls it. The guard holds the
 * callers to the rules and fails when the function gains another caller.
 */
const DELEGATED: Readonly<
  Record<string, { fn: string; callers: readonly string[] }>
> = {
  "src/lib/measurements/import-unchanged-rows.ts": {
    fn: "adoptNaturalKeyTwin",
    callers: ["src/lib/measurements/import-apple-health-export-writer.ts"],
  },
  // The hours are filtered before the hours of one slot are summed.
  "src/lib/measurements/intraday-hour-buckets.ts": {
    fn: "writeHourBuckets",
    callers: ["src/lib/measurements/batch-ingest/write-hours.ts"],
  },
};

function sourceFiles(): string[] {
  const out: string[] = [];
  for (const dir of ["src/lib", "src/app"]) {
    for (const rel of walkSourceFiles(join(ROOT, dir), { floor: 200 })) {
      if (/(^|\/)__tests__\//.test(rel) || /\.test\.tsx?$/.test(rel)) continue;
      out.push(`${dir}/${rel}`);
    }
  }
  return out.sort();
}

function code(path: string): string {
  return stripComments(readSourceText(join(ROOT, path)));
}

/** Files that update a measurement and bring a deleted one back. */
function revivingFiles(): string[] {
  return sourceFiles().filter((path) => {
    const source = code(path);
    return REVIVAL_UPDATE.test(source) && REVIVAL.test(source);
  });
}

function insertingFiles(pattern: RegExp = INSERT): string[] {
  return sourceFiles().filter((path) => pattern.test(code(path)));
}

function companionInsert(model: string): RegExp {
  return new RegExp(
    `\\.\\s*${model}\\s*\\.\\s*(create|createMany|createManyAndReturn|upsert)\\s*\\(`,
  );
}

/** Prisma models, other than `Measurement`, whose body matches `field`. */
function modelsWith(field: RegExp): string[] {
  const schema = readSourceText(join(ROOT, "prisma/schema.prisma"));
  const out: string[] = [];
  for (const block of schema.split(/^model /m).slice(1)) {
    const name = /^(\w+)/.exec(block)![1]!;
    const body = block.slice(0, block.indexOf("\n}"));
    if (name !== "Measurement" && field.test(body)) out.push(name);
  }
  return out.sort();
}

/** Prisma models with a relation field to `Measurement`. */
const LINKED = /^\s+\w+\s+Measurement\??\s+@relation/m;
/** Prisma models with a `MeasurementType` column: a metric a rule can name. */
const TYPED = /^\s+\w+\s+MeasurementType(\[\])?\??(\s|$)/m;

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

  const reviving = revivingFiles();

  it("finds the writes that bring a deleted reading back", () => {
    expect(reviving.length).toBeGreaterThanOrEqual(4);
  });

  it.each(reviving.filter((f) => !(f in EXEMPT) && !(f in DELEGATED)))(
    "%s keeps an excluded reading deleted",
    (file) => {
      expect(code(file)).toMatch(FILTERS);
    },
  );

  it("holds every delegated writer's callers to the rules", () => {
    const all = sourceFiles();
    for (const [file, { fn, callers }] of Object.entries(DELEGATED)) {
      const call = new RegExp(`\\b${fn}\\s*\\(`);
      expect(code(file), file).toMatch(call);
      const found = all.filter((f) => f !== file && call.test(code(f)));
      expect(found, fn).toEqual([...callers].sort());
      for (const caller of callers) {
        expect(code(caller), caller).toMatch(/\bwithoutExcludedReadings\s*\(/);
      }
    }
  });

  it("applies the rules wherever a caller says it did", () => {
    const claiming = sourceFiles().filter((f) => CLAIMS_APPLIED.test(code(f)));
    expect(claiming.length).toBeGreaterThanOrEqual(2);
    for (const file of claiming) {
      expect(code(file), file).toMatch(/\bwithoutExcludedReadings\s*\(/);
    }
  });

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

  it("lists no exemption that writes nothing", () => {
    for (const file of Object.keys(EXEMPT)) {
      expect([...files, ...reviving], file).toContain(file);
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
      .filter((w) => !(w.file in COMPANION_EXEMPT) && !(w.file in DELEGATED))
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

  it.each([
    ["linked to a measurement row", LINKED],
    ["carrying a metric", TYPED],
  ] as const)("knows every model %s", (_what, field) => {
    const models = modelsWith(field);
    expect(models.length).toBeGreaterThanOrEqual(2);
    const known = new Set(
      [...companions, ...Object.keys(NOT_COMPANION)].map((m) =>
        m.toLowerCase(),
      ),
    );
    for (const model of models) {
      expect(known.has(model.toLowerCase()), model).toBe(true);
    }
  });

  it("lists no delegated writer that writes nothing", () => {
    const written = new Set([
      ...revivingFiles(),
      ...writers.map((w) => w.file),
    ]);
    for (const file of Object.keys(DELEGATED)) {
      expect(written.has(file), file).toBe(true);
    }
  });
});
