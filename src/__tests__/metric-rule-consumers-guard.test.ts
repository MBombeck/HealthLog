import { describe, expect, it } from "vitest";
import { join } from "node:path";

import { scanSourceMatches } from "./helpers/source-files";

/**
 * Pulse, blood-pressure status and the pulse tile's statistic each have one
 * rule, and no consumer judges them by a rule of its own.
 *
 *   - A pulse day is judged as its resting heart rate against the resting
 *     band (`isRestingPulseInTarget`). The fixed-band classifier over any
 *     pulse value is gone: the badges used it on the day mean of every
 *     reading, which counted a workout as a day out of range.
 *   - A blood-pressure reading or day is "in target" by
 *     `isBpReadingInTarget`. `classifyBP` names the guideline grade, a label,
 *     and is read only where that label is shown, never to decide a status
 *     the "in target" tile decides differently.
 *   - The pulse tile shows the resting heart rate or the pulse by
 *     `pulseTileMeasure`, on the web tile, the web chart, the batched chart
 *     read and the native summary card alike.
 *
 * Exercise minutes have their own guard
 * (`device-exercise-minutes-guard.test.ts`).
 */

const SRC = join(process.cwd(), "src");

function isSource(rel: string): boolean {
  return (
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__") &&
    !/\.test\.tsx?$/.test(rel)
  );
}

function scan(pattern: RegExp, matchFloor: number) {
  return scanSourceMatches(SRC, pattern, {
    fileFloor: 3000,
    matchFloor,
    include: isSource,
    stripComments: true,
  });
}

const RAW_PULSE_CLASSIFIER = /\bclassifyPulse\s*\(/g;
const BP_GRADE = /\bclassifyBP\s*\(/g;
const PULSE_TILE_CHOICE =
  /\?\s*\[?\s*["'`]RESTING_HEART_RATE["'`]\s*\]?\s*:\s*\[?\s*["'`]PULSE["'`]/g;

const BP_GRADE_READERS: Readonly<Record<string, string>> = {
  "lib/analytics/classifications.ts": "the definition itself",
  "lib/insights/comprehensive-overview/build.ts":
    "the guideline grade shown on the overview",
  "lib/targets/vitals-builder.ts": "the guideline grade on the targets card",
  "lib/analytics/health-alerts.ts": "the grade an alert names",
};

describe("one rule per metric status", () => {
  it("matches the shapes it is meant to catch", () => {
    expect("classifyPulse(dayMean)".match(RAW_PULSE_CLASSIFIER)).not.toBeNull();
    expect(
      "classifyPulseByTarget(v, t)".match(RAW_PULSE_CLASSIFIER),
    ).toBeNull();
    expect("classifyBP(sys, dia)".match(BP_GRADE)).not.toBeNull();
    for (const line of [
      `has ? "RESTING_HEART_RATE" : "PULSE"`,
      `types: has ? ["RESTING_HEART_RATE"] : ["PULSE"],`,
    ]) {
      expect(line.match(PULSE_TILE_CHOICE), line).not.toBeNull();
    }
    expect(`pulseTileMeasure(count)`.match(PULSE_TILE_CHOICE)).toBeNull();
  });

  it("judges no pulse value by the fixed band", () => {
    // The resting-band classifier keeps the scan's floor above zero.
    const matches = scan(/\bclassifyPulse(?:ByTarget)?\b/g, 1);
    expect(
      matches
        .filter((m) => m.text === "classifyPulse")
        .map((m) => `${m.file}:${m.line}`),
    ).toEqual([]);
  });

  it("reads the blood-pressure grade only where the grade is the label", () => {
    const matches = scan(BP_GRADE, Object.keys(BP_GRADE_READERS).length - 1);
    expect(
      matches
        .filter((m) => !(m.file in BP_GRADE_READERS))
        .map((m) => `${m.file}:${m.line}`),
    ).toEqual([]);
    const matched = new Set(matches.map((m) => m.file));
    expect(
      Object.keys(BP_GRADE_READERS).filter(
        (rel) =>
          rel !== "lib/analytics/classifications.ts" && !matched.has(rel),
      ),
    ).toEqual([]);
  });

  it("chooses the pulse tile's statistic in one place", () => {
    const matches = scan(PULSE_TILE_CHOICE, 1);
    expect(matches.map((m) => m.file)).toEqual(["lib/dashboard/pulse-tile.ts"]);
  });
});
