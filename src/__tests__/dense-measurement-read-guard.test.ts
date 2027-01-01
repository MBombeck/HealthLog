/**
 * Structural guard: no reader materialises a dense measurement stream.
 *
 * #1023: a single account syncing heart rate from a watch took the worker
 * down within half an hour. The status-card read was bounded in time
 * (`measuredAt >= now − 91 days`) but not in rows, and a stream sampled every
 * minute or faster turns 91 days into six or seven figures of objects. The
 * read also ran into the statement timeout. The cure was to fold per day in
 * SQL (`readDayAggregates`, `readLiveBuckets`), so the reader's size tracks
 * the number of days, not the sampling rate.
 *
 * The same class kept turning up outside the directories this guard first
 * walked: the targets page read a year of glucose and a month of heart rate,
 * the cycle insights read a year of every outcome channel, the per-kind series
 * read heart-rate variability and blood oxygen raw for ten years, all from
 * `app/api` or a helper beside it. So the guard now covers the request
 * handlers, import, export, the targets and the doctor report as well, and
 * the raw SQL reads of `measurements` anywhere in the tree.
 *
 * Two checks.
 *
 *   1. `measurement.findMany` without a `take`, in the scoped directories,
 *      must be bounded by its `where`: a type named as a literal (or a list of
 *      literals) none of which a device streams, or a key list (`id`,
 *      `externalId` or `measuredAt` `in: [...]`, or an exact `measuredAt`).
 *      Anything else is listed below with the reason it stays bounded.
 *
 *   2. A raw `$queryRaw` / `$queryRawUnsafe` whose statement reads from
 *      `measurements` must fold: `GROUP BY`, `DISTINCT`, `LIMIT`, or a select
 *      list of aggregates only. A statement that returns rows is listed below
 *      with its reason. A statement held in a variable is invisible to the
 *      matcher; that is the check's known blind spot.
 *
 * Both lists are frozen both ways: a new unlisted read fails, and an entry
 * whose read is gone fails too. The floors below fail the guard if a matcher
 * stops finding reads at all, and the "plants" cases run each matcher over a
 * planted offender, which is the mutation proof kept in the suite: the
 * planted findMany of `BLOOD_GLUCOSE` over a year and the planted raw SELECT of
 * every pulse row are both caught. It is a tripwire, not a proof.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  SRC,
  closeOf,
  lineOf,
  measurementReadSourceFiles,
  sparseLiteral,
  typeExprOf,
  whereObject,
} from "./helpers/measurement-read-scan";

const SCOPED_DIRS = [
  "lib/insights/",
  "lib/jobs/",
  "lib/rollups/",
  "lib/ai/",
  "lib/analytics/",
  "lib/dashboard/",
  "lib/daily/",
  // Widened in v1.39.7: the request handlers and the helpers they lean on.
  "app/api/",
  "lib/import",
  "lib/export",
  "lib/targets/",
  "lib/doctor-report",
  // Request-handler logic moved out of its route into a service keeps the
  // route's scope.
  "lib/measurements/batch-ingest/",
  "lib/measurements/create/",
  "lib/measurements/list/measurement-list.ts",
  // The same-reading match both batch routes and the provider syncs ask.
  "lib/measurements/same-reading.ts",
  "lib/measurements/relayed-copies.ts",
  "lib/medications/read-medication.ts",
  "lib/medications/update-medication/",
  "lib/medications/delete-medication.ts",
  "lib/medications/record-intake/",
  "lib/medications/list-intake-events.ts",
  "lib/medications/intake-today.ts",
  "lib/medications/intake-compliance.ts",
  "lib/medications/update-intake-status/",
  "lib/medications/intake-bulk/",
];

/**
 * Untaken reads whose `where` neither names sparse literal types nor a key
 * list, keyed `<file>::<type expression>`, with why each stays bounded.
 */
const ALLOWED: Record<string, string> = {
  'lib/export/screen-time-backup.ts::"SCREEN_TIME"':
    "A phone's day figure, one row per day, read for the days the export writes.",
  "lib/insights/score-history.ts::(shorthand)":
    "STRESS_SCORE or STRAIN_SCORE (the `type` argument), the COMPUTED rows the nightly jobs write, one a day, over the history window.",
  "lib/insights/daily-results/refresh.ts::SCORE_TYPE[result]":
    "STRAIN_SCORE, STRESS_SCORE or RECOVERY_SCORE, the server's own COMPUTED rows, one a day, over 42 days.",
  "lib/analytics/summaries-slice-passes.ts::(shorthand)":
    "one hourly-mean type (pulse) over one local day, the latest: the same rows the day view reads for that day, bounded by a day, not by the sampling history",
  "lib/insights/comparison-snapshot.ts::(shorthand)":
    'Only reached for SLEEP_DURATION (guarded by `type === "SLEEP_DURATION"`); a few stage rows per night.',
  "lib/insights/derived/vascular-age.ts::VASCULAR_AGE_TYPE":
    "A constant for a type written at most a few times a day.",
  "lib/insights/derived/fitness-age.ts::VO2_MAX_TYPE":
    "A constant for VO2 max, written at most daily.",
  "lib/insights/derived/six-minute-walk.ts::SIX_MINUTE_WALK_TYPE":
    "A constant for six-minute-walk distance, written at most daily.",
  "lib/insights/derived/wellness-scores.ts::measurementType":
    "Daily computed / provider scores (recovery, strain, readiness), one row per day.",
  'lib/ai/coach/snapshot-blocks/snapshot-reads.ts::"BLOOD_GLUCOSE" as never':
    "Clinical CGM metrics (time in range, SD / CV, J-index, LBGI / HBGI, reading span) are functions of the individual readings, which a per-day aggregate cannot reproduce. 30 days at a sensor's fixed rate (at most one a minute) stays below 45 000 rows.",
  'lib/dashboard/snapshot.ts::"BLOOD_GLUCOSE"':
    "Same 30-day clinical glucose panel as the coach snapshot (per-reading metrics), grouped by meal context.",
  "lib/analytics/score/reader.ts::{ in: types":
    "Health-score inputs: steps (drained to one row per day nightly), sleep, waist, weight, blood pressure, fasting glucose only.",
  'lib/analytics/response/glucose.ts::"BLOOD_GLUCOSE"':
    "The 30-day per-context glucose summary, the same window and bound as the dashboard and coach glucose panels: at a sensor's fixed rate, below 45 000 rows.",
  "lib/measurements/create/create-sleep-stage.ts::(shorthand)":
    "Cross-source merge probe for one posted sleep segment: SLEEP_DURATION in a ±tolerance window around its end.",
  "lib/targets/build-response.ts::{ in: types.filter(isReadAsRows)":
    "Thirty days of weight, blood pressure, resting heart rate and body fat. `isReadAsRows` leaves out PULSE and ACTIVITY_STEPS, which fold in SQL.",
  "lib/analytics/intraday-vital-io.ts::(shorthand)":
    "One local day of one source's hourly `stats:` rows of SpO2 or HRV: at most 24. The day's raw readings fold in SQL (`readLocalDayMinuteBuckets`); the source probe is a groupBy, one row per source.",
  'lib/analytics/intraday-pulse-io.ts::"PULSE"':
    "One local day of PULSE `stats:` rows only (`externalId` starts with `stats:`): uploaded ten-minute buckets and folded hours, at most 144 + 24 a day per source. The day's raw readings fold in SQL (`readLocalDayMinuteBuckets`).",
  "lib/insights/recent-readings.ts::(shorthand)":
    "Thirty days of one type, read as rows only after `countReadingsUpTo` has shown they number at most `DENSE_READ_CAP`; beyond it the window is read as hour cells in SQL.",
  "lib/doctor-report/collect.ts::{ in: types":
    "The rest of the range's first and last day for the summed types only (steps, energy, distance), at most 50 hours at each end.",
  "lib/doctor-report/collect.ts::{ notIn: rawExcluded":
    "The report window's sparse types. Pulse, heart-rate variability and blood oxygen over 10 000 readings or any window over 90 days, and glucose over 90 days, are in `rawExcluded` and read as day buckets; glucose inside 90 days stays raw for the clinical panel (per-reading metrics), below 26 000 rows at a sensor's rate.",
};

/**
 * Raw statements that read rows of `measurements` without folding them, keyed
 * `<file>::<ordinal among this file's unfolded statements>`, with why each
 * stays bounded.
 */
const ALLOWED_SQL: Record<string, string> = {
  "lib/analytics/score/activity-read.ts::1":
    "The activity pillar's 42 days of steps (drained to one row per day nightly) and of the device's daily exercise, moderate and vigorous minutes, one row per day and source, read in one statement with the account's workouts.",
  "lib/setup/resolve.ts::1":
    "One `EXISTS` probe per setup row: whether the account holds any reading at all, answered by the first index hit.",
  "lib/analytics/bp-in-target-fast-path.ts::1":
    "Canonical-source blood pressure, one type over 365 days: a cuff, a few readings a day. The in-target pairing needs the individual readings.",
  "lib/insights/comprehensive-aggregator.ts::1":
    "Canonical-source blood pressure and weight over 90 days: sparse types, a few rows a day.",
  "lib/measurements/batch-ingest/merge-candidates.ts::1":
    "Cross-source merge probe: one ±tolerance window around each posted reading's instant, so the rows found are bounded by the batch size.",
  "app/api/measurements/[id]/route.ts::1":
    "Locks the rows of one blood pressure reading by their ids: three at most.",
  "lib/measurements/same-reading.ts::1":
    "The same-reading match: one ±tolerance window around each posted reading's instant, so the rows found are bounded by the batch size.",
  "lib/measurements/reconcile-external-measurement.ts::1":
    "Row locks (`FOR UPDATE`) on an id list the caller already read; returns those ids only.",
  "lib/measurements/create/create-readings.ts::1":
    "Row lock (`FOR UPDATE`) on the one stored night a sleep apnea entry replaces, by its id.",
  "lib/jobs/pulse-day-mean.ts::1":
    "Selects one row per account; `measurements` is read only inside the MIN / MAX scalar subqueries of each row.",
  "lib/jobs/pr-detection.ts::1":
    "Selects account ids; `measurements` is read inside `EXISTS`, one row per account at most.",
  "lib/jobs/dense-intraday-hourly-rebuild.ts::1":
    "Selects account ids from `users`; `measurements` is read inside `EXISTS`, one row per account at most.",
  "lib/rollups/measurement-coverage.ts::1":
    "Selects from `unnest` of the caller's type list; `measurements` is read inside `EXISTS`, one row per type at most.",
  "lib/dashboard/summary-reads.ts::1":
    "Selects from `unnest` of the type list; `measurements` is read only inside COUNT scalar subqueries, before the fold window for a type the DAY rollups cover.",
  "lib/measurements/read-glucose-ketone-index.ts::1":
    "Ketone readings in the window: typed off a fingerstick meter, a few a day at most. Each one is paired with a glucose reading, so the rows themselves are needed.",
  "lib/dashboard/summary-reads.ts::2":
    "Selects from `generate_series` of the streak window's local days; `measurements` is read inside `EXISTS`, one row per day at most.",
};

interface UntakenRead {
  file: string;
  line: number;
  typeExpr: string;
}

/** A `where` that pins rows by key rather than by a window. */
function keyBounded(call: string): boolean {
  const where = whereObject(call) ?? "";
  return (
    /\b(?:id|externalId|measuredAt)\s*:\s*\{\s*in\s*:/.test(where) ||
    /\bmeasuredAt\s*:\s*(?![\s{])/.test(where)
  );
}

/** Every untaken `measurement.findMany` in `src`, with its type expression. */
function untakenFindManyReads(
  file: string,
  src: string,
): { all: number; untaken: UntakenRead[] } {
  let all = 0;
  const untaken: UntakenRead[] = [];
  // Whitespace-tolerant: a call split across lines still matches.
  const re = /\.measurement\s*\.\s*findMany\s*\(/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    all += 1;
    const call = src.slice(m.index, closeOf(src, m.index + m[0].length - 1));
    if (/\btake\b/.test(call)) continue;
    if (keyBounded(call)) continue;
    // A type expression can itself contain a full bracket (`{ in: [...] }`);
    // the regex above stops at the first `,` / `}` / newline, which is the
    // stable key the allowlist uses.
    untaken.push({
      file,
      line: lineOf(src, m.index),
      typeExpr: typeExprOf(call),
    });
  }
  return { all, untaken };
}

/** The statement text of the raw call starting at `at`, or null if opaque. */
function statementAt(src: string, at: number): string | null {
  let i = at;
  // Skip a type argument: `$queryRaw<Array<{ … }>>`.
  if (src[i] === "<") {
    let depth = 1;
    i += 1;
    while (depth > 0 && i < src.length) {
      if (src[i] === "<") depth += 1;
      else if (src[i] === ">") depth -= 1;
      i += 1;
    }
  }
  while (/\s/.test(src[i] ?? "")) i += 1;
  if (src[i] === "`") {
    // Tagged template: up to the matching backtick, skipping `${ … }`.
    let j = i + 1;
    while (j < src.length && src[j] !== "`") {
      if (src[j] === "$" && src[j + 1] === "{") j = closeOf(src, j + 1);
      else j += 1;
    }
    return src.slice(i, j + 1);
  }
  if (src[i] === "(") return src.slice(i, closeOf(src, i));
  return null;
}

const READS_MEASUREMENTS =
  /\bFROM\s+"?measurements"?(?![_\w])|canonicalMeasurementsFrom\s*\(/i;
const FOLDS =
  /GROUP\s+BY|\bDISTINCT\b|\bLIMIT\b|^[\s`(]*(?:Prisma\.sql`)?\s*SELECT\s+(?:COUNT|SUM|AVG|MIN|MAX|STDDEV_POP)\s*\(/i;

interface RawRead {
  file: string;
  line: number;
  folds: boolean;
}

/** Every raw statement in `src` that reads from `measurements`. */
function rawMeasurementReads(file: string, src: string): RawRead[] {
  const out: RawRead[] = [];
  const re = /\.\$queryRaw(?:Unsafe)?\b/g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const statement = statementAt(src, m.index + m[0].length);
    if (statement === null || !READS_MEASUREMENTS.test(statement)) continue;
    out.push({
      file,
      line: lineOf(src, m.index),
      folds: FOLDS.test(statement),
    });
  }
  return out;
}

function scan() {
  let all = 0;
  const untaken: UntakenRead[] = [];
  const raw: RawRead[] = [];
  for (const file of measurementReadSourceFiles()) {
    const src = readFileSync(join(SRC, file), "utf8");
    raw.push(...rawMeasurementReads(file, src));
    if (!SCOPED_DIRS.some((d) => file.startsWith(d))) continue;
    const reads = untakenFindManyReads(file, src);
    all += reads.all;
    untaken.push(...reads.untaken);
  }
  return { all, untaken, raw };
}

/** `<file>::<n>` for the n-th unfolded statement of each file. */
function unfoldedKeys(raw: readonly RawRead[]): Map<string, RawRead> {
  const keys = new Map<string, RawRead>();
  const perFile = new Map<string, number>();
  for (const read of raw) {
    if (read.folds) continue;
    const n = (perFile.get(read.file) ?? 0) + 1;
    perFile.set(read.file, n);
    keys.set(`${read.file}::${n}`, read);
  }
  return keys;
}

describe("dense measurement reads stay bounded (#1023)", () => {
  const { all, untaken, raw } = scan();

  it("finds the reads it is meant to police", () => {
    // Guard against a matcher that silently matches nothing.
    // Pinned below the counts on 2026-10-01 (82 / 45 / 37 / 33). Seven
    // capped multi-type findMany reads moved to the per-type raw read
    // (#1398), leaving 71 on 2026-11-16.
    expect(all).toBeGreaterThanOrEqual(65);
    expect(untaken.length).toBeGreaterThanOrEqual(40);
    expect(raw.length).toBeGreaterThanOrEqual(33);
    expect(raw.filter((r) => r.folds).length).toBeGreaterThanOrEqual(30);
  });

  it("every untaken read names sparse literal types, a key list, or is listed with its reason", () => {
    const offenders = untaken
      .filter((r) => !sparseLiteral(r.typeExpr))
      .filter((r) => !(`${r.file}::${r.typeExpr}` in ALLOWED))
      .map((r) => `${r.file}:${r.line} type ${r.typeExpr}`);
    expect(offenders).toEqual([]);
  });

  it("every listed exception still exists", () => {
    const present = new Set(untaken.map((r) => `${r.file}::${r.typeExpr}`));
    expect(Object.keys(ALLOWED).filter((k) => !present.has(k))).toEqual([]);
  });

  it("every raw read of measurements folds or is listed with its reason", () => {
    const keys = unfoldedKeys(raw);
    const offenders = [...keys]
      .filter(([key]) => !(key in ALLOWED_SQL))
      .map(([key, read]) => `${key} (line ${read.line})`);
    expect(offenders).toEqual([]);
    expect(Object.keys(ALLOWED_SQL).filter((k) => !keys.has(k))).toEqual([]);
  });

  it("the readers fixed for #1023 fold in SQL rather than reading rows", () => {
    for (const file of [
      "lib/insights/graded-series.ts",
      "lib/rollups/tiered-context.ts",
      "lib/jobs/coach-plan-review.ts",
      "lib/measurements/daily-series-read.ts",
      "lib/insights/derived/baseline.ts",
      "lib/targets/glucose-read.ts",
    ]) {
      const src = readFileSync(join(SRC, file), "utf8");
      expect(src, file).not.toMatch(/\.measurement\s*\.\s*findMany\s*\(/);
    }
  });

  it("covers the same-reading match, wherever it is asked from", () => {
    // One raw statement, registered in `ALLOWED_SQL`.
    expect(ALLOWED_SQL).toHaveProperty(["lib/measurements/same-reading.ts::1"]);
    // The copies are read a page at a time.
    const copies = untakenFindManyReads(
      "lib/measurements/relayed-copies.ts",
      readFileSync(join(SRC, "lib/measurements/relayed-copies.ts"), "utf8"),
    );
    expect(copies.all).toBeGreaterThan(0);
    expect(copies.untaken).toEqual([]);
  });

  it("plants: an unbounded findMany of a dense type is caught", () => {
    const planted = `
      const rows = await prisma.measurement.findMany({
        where: { userId, type: "BLOOD_GLUCOSE", measuredAt: { gte: oneYearAgo } },
        select: { value: true, measuredAt: true },
      });`;
    const { all: n, untaken: found } = untakenFindManyReads(
      "app/api/planted/route.ts",
      planted,
    );
    expect(n).toBe(1);
    expect(found.map((r) => r.typeExpr)).toEqual(['"BLOOD_GLUCOSE"']);
    expect(sparseLiteral(found[0].typeExpr)).toBe(false);
    // The same read with a key list or a take is bounded.
    expect(
      untakenFindManyReads(
        "x.ts",
        planted.replace("measuredAt: { gte", "id: { in: ids }, x: { gte"),
      ).untaken,
    ).toEqual([]);
    expect(
      untakenFindManyReads(
        "x.ts",
        planted.replace("select:", "take: 10, select:"),
      ).untaken,
    ).toEqual([]);
    // A list of sparse literals passes; one dense member does not.
    expect(sparseLiteral('{ in: ["WEIGHT", "BODY_FAT"]')).toBe(true);
    expect(sparseLiteral('{ in: ["WEIGHT", "PULSE"]')).toBe(false);
  });

  it("plants: a raw SELECT of rows from measurements is caught", () => {
    const planted =
      "const rows = await prisma.$queryRaw<Array<{ v: number }>>`\n" +
      '  SELECT m."value" FROM measurements m\n' +
      '  WHERE m."user_id" = ${userId} AND m."type" = \'PULSE\'\n' +
      "`;";
    const reads = rawMeasurementReads("lib/planted.ts", planted);
    expect(reads).toHaveLength(1);
    expect(reads[0].folds).toBe(false);
    const folded = rawMeasurementReads(
      "lib/planted.ts",
      planted.replace("WHERE", "WHERE true GROUP BY 1 HAVING true AND"),
    );
    expect(folded[0].folds).toBe(true);
    const aggregate = rawMeasurementReads(
      "lib/planted.ts",
      planted.replace('SELECT m."value"', 'SELECT COUNT(*), AVG(m."value")'),
    );
    expect(aggregate[0].folds).toBe(true);
  });
});
