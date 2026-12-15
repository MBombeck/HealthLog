import { describe, expect, it } from "vitest";
import { join } from "node:path";

import { scanSourceMatches } from "./helpers/source-files";

/**
 * One definition of a day's exercise minutes
 * (`src/lib/analytics/score/device-exercise-minutes.ts`).
 *
 * The activity score counted Apple's exercise minutes and Garmin's and
 * Withings' moderate and vigorous minutes; the activity calendar read
 * Apple's type alone. A Garmin day earned exercise points and showed no
 * minutes on the calendar. Both now read through the one module, and this
 * guard fails on any other file that names one of the three minute types,
 * unless it is listed below with its reason. None of the reasons may be
 * "a reader of a day's exercise minutes".
 */

const SRC = join(process.cwd(), "src");
const MINUTE_TYPE =
  /["'`](?:EXERCISE_MINUTES|MODERATE_ACTIVITY_MINUTES|VIGOROUS_ACTIVITY_MINUTES)["'`]/g;

const ALLOWED: Readonly<Record<string, string>> = {
  "lib/analytics/score/device-exercise-minutes.ts": "the definition itself",
  "lib/garmin/map.ts": "a writer: Garmin reports moderate and vigorous",
  "lib/withings/sync-activity.ts":
    "a writer: Withings reports moderate and intense",
  "lib/measurements/apple-health-mapping.ts":
    "a writer: Apple's exercise time, and its day-sum flag",
  "lib/measurements/categories.ts": "the category of each type",
  "lib/measurements/display-transform.ts": "the display grain of each type",
  "lib/modules/measurement-scope.ts": "the module that owns each type",
  "lib/signals/registry.ts": "the per-type signal entries",
  "lib/validations/measurement.ts": "the type enum",
  "lib/insights/correlation-channels.ts":
    "a per-type correlation channel for Apple's exercise ring, named after its type",
};

function isSource(rel: string): boolean {
  return (
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__") &&
    !/\.test\.tsx?$/.test(rel)
  );
}

describe("a day's exercise minutes have one definition", () => {
  it("matches the shapes it is meant to catch", () => {
    for (const line of [
      `dailyAggregate(userId, tz, p, "EXERCISE_MINUTES", from, to)`,
      `const T = ['MODERATE_ACTIVITY_MINUTES'];`,
      "where: { type: `VIGOROUS_ACTIVITY_MINUTES` }",
    ]) {
      expect(line.match(MINUTE_TYPE), line).not.toBeNull();
    }
    for (const line of [
      `EXERCISE_MINUTES: "minutes",`,
      `"metric:EXERCISE_MINUTES",`,
      `DEVICE_EXERCISE_MINUTE_TYPES`,
    ]) {
      expect(line.match(MINUTE_TYPE), line).toBeNull();
    }
  });

  it("names the minute types only where the reason is written down", () => {
    const matches = scanSourceMatches(SRC, MINUTE_TYPE, {
      fileFloor: 3000,
      matchFloor: Object.keys(ALLOWED).length,
      include: isSource,
      stripComments: true,
    });
    const offenders = matches
      .filter((m) => !(m.file in ALLOWED))
      .map((m) => `${m.file}:${m.line}  ${m.text}`);
    expect(offenders).toEqual([]);
    // An entry whose file no longer names a minute type is stale: drop it.
    const matched = new Set(matches.map((m) => m.file));
    expect(Object.keys(ALLOWED).filter((rel) => !matched.has(rel))).toEqual([]);
  });
});
