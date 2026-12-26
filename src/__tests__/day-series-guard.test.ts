import { describe, expect, it } from "vitest";
import { join } from "node:path";

import {
  buildMeasurementDailySeries,
  dayValueReadings,
} from "@/lib/measurements/day-series";
import { metricDailyPoints } from "@/lib/insights/mood-crosstab";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "./helpers/source-files";

/**
 * One definition of a measurement type's value on a day
 * (`src/lib/measurements/day-series.ts`).
 *
 * The mood and cycle crosstabs summed a calendar day's sleep rows (in-bed
 * and awake included, a night split at midnight); the mood page paired mood
 * with a plain mean of raw rows; the Coach, the MCP series and the AI
 * features averaged raw steps chunks; the doctor report averaged them too.
 * Each of these readers now takes its day values from the one definition,
 * and this guard keeps them there.
 */

const SRC = join(process.cwd(), "src");

/** The readers that turn a type's rows into day values, each through the rule. */
const DAY_VALUE_READERS = [
  "lib/insights/correlation-channel-series.ts",
  "lib/insights/mood-crosstab.ts",
  "lib/ai/coach/snapshot-prelude.ts",
  "lib/doctor-report/collect.ts",
  "lib/insights/activity-feature.ts",
] as const;

/**
 * A collection of summed types that lists sleep: summing a day's sleep rows
 * is the definition this guard retired. Sleep is the night's time asleep.
 */
const SLEEP_AS_SUM =
  /\b[A-Z_]*SUM[A-Z_]*\s*(?::[^=]+)?=\s*(?:new\s+Set[^(]*\()?\s*\[[^\]]*["'`]SLEEP_DURATION["'`]/g;

function isSource(rel: string): boolean {
  return (
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__") &&
    !/\.test\.tsx?$/.test(rel)
  );
}

describe("a measurement type's day value has one definition", () => {
  it("reads a night's sleep from its stages, never in-bed or awake", () => {
    const at = (iso: string) => new Date(iso);
    const row = (
      iso: string,
      value: number,
      stage: "IN_BED" | "CORE" | "DEEP" | "REM" | "AWAKE",
    ) => ({
      value,
      at: at(iso),
      source: "WHOOP" as const,
      deviceType: null,
      ingestTokenId: null,
      externalId: null,
      sleepStage: stage,
      timeZone: null,
    });
    const points = buildMeasurementDailySeries(
      "SLEEP_DURATION",
      [
        row("2026-06-01T06:00:00Z", 500, "IN_BED"),
        row("2026-06-01T02:00:00Z", 160, "CORE"),
        row("2026-06-01T04:40:00Z", 160, "DEEP"),
        row("2026-06-01T05:40:00Z", 160, "REM"),
        row("2026-06-01T06:00:00Z", 20, "AWAKE"),
      ],
      "UTC",
      null,
    );
    expect(points).toEqual([{ day: "2026-06-01", value: 480 }]);
  });

  it("reads a cumulative day as one source's total, stamped at its last reading", () => {
    const row = (
      iso: string,
      value: number,
      source: "APPLE_HEALTH" | "GARMIN",
    ) => ({
      value,
      measuredAt: new Date(iso),
      source,
      deviceType: null,
      ingestTokenId: null,
      externalId: null,
      timeZone: null,
    });
    expect(
      dayValueReadings(
        "ACTIVITY_STEPS",
        [
          row("2026-06-01T08:00:00Z", 3000, "APPLE_HEALTH"),
          row("2026-06-01T18:00:00Z", 5000, "APPLE_HEALTH"),
          row("2026-06-01T20:00:00Z", 9000, "GARMIN"),
        ],
        "UTC",
        { steps: ["GARMIN", "APPLE_HEALTH"] },
      ),
    ).toEqual([{ value: 9000, measuredAt: new Date("2026-06-01T20:00:00Z") }]);
  });

  it("pairs mood with the pulse day every surface shows, the mean of its hours", () => {
    const rows = [
      ...Array.from({ length: 60 }, (_, i) => ({
        type: "PULSE",
        value: 150,
        measuredAt: new Date(Date.parse("2026-06-01T10:00:00Z") + i * 30_000),
        source: "APPLE_HEALTH" as const,
      })),
      ...[12, 14, 16].map((h) => ({
        type: "PULSE",
        value: 60,
        measuredAt: new Date(`2026-06-01T${h}:30:00Z`),
        source: "APPLE_HEALTH" as const,
      })),
    ];
    expect(
      metricDailyPoints(
        rows,
        "PULSE",
        null,
        "UTC",
        new Date("2026-06-02T09:00:00Z"),
      ),
    ).toEqual([{ dayOffset: 1, value: 82.5 }]);
  });

  it("files a reading on its own zone's day", () => {
    // 23:30 UTC is the evening in New York and past midnight in Berlin: the
    // day view files it under 1 June, so every day value does too.
    const row = (
      value: number,
      timeZone: string | null,
      source: "APPLE_HEALTH" | "GARMIN" = "APPLE_HEALTH",
    ) => ({
      value,
      measuredAt: new Date("2026-06-01T23:30:00Z"),
      at: new Date("2026-06-01T23:30:00Z"),
      source,
      deviceType: null,
      ingestTokenId: null,
      externalId: null,
      sleepStage: null,
      timeZone,
    });
    const days = (type: "WEIGHT" | "PULSE" | "ACTIVITY_STEPS") =>
      buildMeasurementDailySeries(
        type,
        [row(80, "America/New_York")],
        "Europe/Berlin",
        null,
      ).map((p) => p.day);
    expect(days("WEIGHT")).toEqual(["2026-06-01"]);
    expect(days("PULSE")).toEqual(["2026-06-01"]);
    expect(days("ACTIVITY_STEPS")).toEqual(["2026-06-01"]);
    // Without a zone the profile zone decides, as before.
    expect(
      buildMeasurementDailySeries(
        "WEIGHT",
        [row(80, null)],
        "Europe/Berlin",
        null,
      ).map((p) => p.day),
    ).toEqual(["2026-06-02"]);
    // The canonical pick weighs two sources on that same day.
    expect(
      dayValueReadings(
        "ACTIVITY_STEPS",
        [
          row(9000, "America/New_York", "GARMIN"),
          { ...row(3000, null), measuredAt: new Date("2026-06-01T12:00:00Z") },
        ],
        "Europe/Berlin",
        { steps: ["GARMIN", "APPLE_HEALTH"] },
      ),
      // 23:30Z is already the 2nd in Berlin: stamped there, a reader that
      // takes the day off the stamp would file the 1st's total a day late.
    ).toEqual([{ value: 9000, measuredAt: new Date("2026-06-01T10:00:00Z") }]);
  });

  it.each(DAY_VALUE_READERS)(
    "%s reads its day values through the rule",
    (rel) => {
      const code = stripComments(readSourceText(join(SRC, rel)));
      expect(code).toMatch(
        /from\s+["']@\/lib\/measurements\/day-series(?:-read)?["']/,
      );
    },
  );

  it("matches a summed-types collection that lists sleep", () => {
    for (const line of [
      `const CROSSTAB_SUM_TYPES = new Set<string>([\n  "ACTIVE_ENERGY_BURNED",\n  "SLEEP_DURATION",\n]);`,
      `const SUMMED_TYPES = ["SLEEP_DURATION", "ACTIVITY_STEPS"];`,
      `export const DAY_SUM_TYPES: readonly string[] = ["SLEEP_DURATION"];`,
    ]) {
      expect(line.match(SLEEP_AS_SUM), line).not.toBeNull();
    }
    for (const line of [
      `const CROSSTAB_SUM_TYPES = new Set<string>(["ACTIVITY_STEPS"]);`,
      `const NIGHT_TYPES = ["SLEEP_DURATION"];`,
    ]) {
      expect(line.match(SLEEP_AS_SUM), line).toBeNull();
    }
  });

  it("sums sleep rows nowhere", () => {
    const files = walkSourceFiles(SRC, { floor: 3000 }).filter(isSource);
    const once = new RegExp(SLEEP_AS_SUM.source);
    const offenders = files.filter((rel) =>
      once.test(stripComments(readSourceText(join(SRC, rel)))),
    );
    expect(offenders).toEqual([]);
  });
});
