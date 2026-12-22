/**
 * Where a reading's local day is still read in the profile zone.
 *
 * Since 0520 a reading may carry the zone it was taken in, and the day view,
 * the day aggregates, the daily series and the sleep clock place it on its
 * own local day (`reading-zone.ts`). The doctor report and the BP status did
 * not, so a reading taken abroad sat on one day in the app and another in
 * the report. Those two read the reading's zone now; the files below still
 * place readings on the profile zone's day, either by SQL
 * (`"measured_at" AT TIME ZONE`), in code (`userDayKey(x.measuredAt, …)`), or
 * through a day-key callback (`(d) => userDayKey(d, tz)`) handed to a bucketer
 * such as `pickCanonicalSourceRows`. The callback form was invisible to the
 * first two matchers, which is how the doctor report's source pick kept the
 * profile day while this file said it read the reading's zone; the bucketer
 * now hands the row to its callback, and `readingDayKeyIn` is the one that
 * reads it.
 *
 * A ratchet, not a verdict: some of them are right as they are (UTC rollup
 * buckets, window bounds, step-source days that are profile days by
 * definition), the rest are to move onto `readingWallSql` / `readingDayKey`.
 * A new file that places readings by the profile zone fails here; a file
 * that moves off it must leave the list, so the list only shrinks.
 */
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

const SRC = join(process.cwd(), "src");

const SQL_PROFILE_DAY = /measured_at"\)?\s*AT TIME ZONE/;
const CODE_PROFILE_DAY = /userDayKey\(\s*[A-Za-z_$][\w$.]*\.measuredAt\b/;
/**
 * `(d) => userDayKey(d, tz)`, `(at: Date) => userDayKey(at, zone)`,
 * `(d: Date): string => userDayKey(d, tz)`.
 */
const CALLBACK_PROFILE_DAY =
  /\(\s*([A-Za-z_$][\w$]*)\s*(?::\s*Date\s*)?\)\s*(?::\s*string\s*)?=>\s*userDayKey\(\s*\1\s*,/;

const BASELINE_SQL = [
  "lib/activity/calendar-read.ts",
  "lib/analytics/resting-pulse-read.ts",
  "lib/day/daily-stats.ts",
  "lib/environment/air-quality-history.ts",
  "lib/gamification/achievements-result.ts",
  "lib/insights/correlation-channel-series.ts",
  "lib/measurements/day-aggregates.ts",
  "lib/measurements/dense-series-read.ts",
  "lib/rollups/tiered-context.ts",
  "lib/targets/glucose-read.ts",
  "lib/tz/reading-zone-sql.ts",
  "lib/withings/other-step-source-days.ts",
];

const BASELINE_CODE = [
  "lib/ai/coach/snapshot-series.ts",
  "lib/analytics/correlations-fast-path.ts",
  "lib/analytics/score/reader.ts",
  "lib/day/scores.ts",
  "lib/export/paged-measurements.ts",
  "lib/gamification/expansion-metrics.ts",
  "lib/illness/correlation-read.ts",
  "lib/insights/comprehensive-overview/daily-series.ts",
  "lib/insights/derived/coach-read.ts",
  "lib/insights/derived/wellness-scores.ts",
  "lib/insights/signals-of-day.ts",
  "lib/jobs/oura-backfill.ts",
  "lib/measurements/consolidation-base.ts",
  "lib/measurements/folded-window.ts",
  "lib/measurements/intraday-cumulative-profile.ts",
  "lib/search/search-records.ts",
  "lib/targets/consistency.ts",
  "lib/targets/glucose-read.ts",
  "lib/targets/vitals-builder.ts",
  "lib/timeline/load-timeline.ts",
  "lib/timeline/readiness.ts",
];

/**
 * Day-key callbacks in the profile zone. Some are right by definition (the
 * resting-pulse proxy and the hourly cells arrive with their day already
 * decided, intake and meal days are profile days); the rest bucket raw
 * readings and are to move onto `readingDayKeyIn`.
 */
const BASELINE_CALLBACK = [
  "lib/activity/calendar-read.ts",
  "lib/analytics/correlations-fast-path.ts",
  "lib/analytics/intraday-pulse-io.ts",
  "lib/analytics/resting-pulse-read.ts",
  "lib/analytics/score/activity-read.ts",
  "lib/analytics/score/device-exercise-minutes.ts",
  "lib/analytics/score/reader.ts",
  "lib/daily/morning-refresh-trigger.ts",
  "lib/gamification/achievements-result.ts",
  "lib/garmin/sync.ts",
  "lib/insights/comprehensive-overview/resting-pulse-daily.ts",
  "lib/insights/pulse-status.ts",
  "lib/insights/signals-of-day.ts",
  "lib/personal-records/pr-detection-worker.ts",
  "lib/targets/vitals-builder.ts",
];

function matching(pattern: RegExp): string[] {
  return walkSourceFiles(SRC, { floor: 3000 })
    .filter((p) => p.startsWith("lib/") || p.startsWith("app/"))
    .filter((p) => !p.includes("__tests__") && !/\.test\.tsx?$/.test(p))
    .filter((p) => pattern.test(stripComments(readSourceText(join(SRC, p)))))
    .sort();
}

describe("readers that place a reading on the profile zone's day", () => {
  it("in SQL are only the known ones", () => {
    const found = matching(SQL_PROFILE_DAY);
    expect(found.length).toBeGreaterThan(0);
    expect(
      found,
      "Place a reading on its own day with readingWallSql() (src/lib/tz/reading-zone-sql.ts); remove a file from the list once it does.",
    ).toEqual([...BASELINE_SQL].sort());
  });

  it("in code are only the known ones", () => {
    const found = matching(CODE_PROFILE_DAY);
    expect(found.length).toBeGreaterThan(0);
    expect(
      found,
      "Place a reading on its own day with readingDayKey() (src/lib/tz/reading-zone.ts); remove a file from the list once it does.",
    ).toEqual([...BASELINE_CODE].sort());
  });

  it("through a day-key callback are only the known ones", () => {
    const found = matching(CALLBACK_PROFILE_DAY);
    expect(found.length).toBeGreaterThan(0);
    expect(
      found,
      "Hand a bucketer readingDayKeyIn(profileZone) (src/lib/tz/reading-zone.ts) so each row lands on its own day; remove a file from the list once it does.",
    ).toEqual([...BASELINE_CALLBACK].sort());
  });

  it("recognise the callback form", () => {
    // The matcher's positive control: every spelling a bucketer is handed.
    expect(CALLBACK_PROFILE_DAY.test("(d) => userDayKey(d, tz)")).toBe(true);
    expect(
      CALLBACK_PROFILE_DAY.test("(at: Date) => userDayKey(at, zone)"),
    ).toBe(true);
    expect(
      CALLBACK_PROFILE_DAY.test("(d: Date): string => userDayKey(d, tz)"),
    ).toBe(true);
    expect(CALLBACK_PROFILE_DAY.test("(d) => userDayKey(now, tz)")).toBe(false);
  });

  it("do not include the doctor report, the BP status, the source picks or the day values", () => {
    for (const f of [
      "lib/doctor-report-helpers.ts",
      "lib/measurements/day-series.ts",
      "lib/insights/bmi-status.ts",
      "lib/insights/mood-crosstab.ts",
      "lib/insights/recent-readings.ts",
      "lib/doctor-report/dense-buckets.ts",
      "lib/insights/blood-pressure-status.ts",
      "lib/analytics/bp-in-target.ts",
      "lib/insights/bucket-series.ts",
    ]) {
      expect([
        ...BASELINE_SQL,
        ...BASELINE_CODE,
        ...BASELINE_CALLBACK,
      ]).not.toContain(f);
    }
  });
});
