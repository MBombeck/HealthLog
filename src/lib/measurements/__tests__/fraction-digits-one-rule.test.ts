/**
 * GUARD: one rule for how many fraction digits a metric is shown with.
 *
 * The measurement list and the metric pages each kept a list of the types
 * shown as whole numbers, and the lists drifted: active energy read "666 kcal"
 * in the list and "Min 551.0 kcal" on its page, a visceral fat level the other
 * way round. `isWholeNumberMetric` is the one list; the list cell and the
 * stat strips both answer from it, for every measurement type.
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MeasurementType } from "@/generated/prisma/client";
import { rawDisplayFractionDigits } from "@/lib/measurements/display-transform";
import { scanSourceMatches } from "@/__tests__/helpers/source-files";
import {
  isWholeNumberMetric,
  metricFractionDigits,
} from "@/lib/measurements/value-domain";

const TYPES = Object.values(MeasurementType) as string[];

describe("fraction digits follow one rule", () => {
  it("enumerates the measurement types (an empty sweep proves nothing)", () => {
    expect(TYPES.length).toBeGreaterThan(100);
    expect(TYPES.filter(isWholeNumberMetric).length).toBeGreaterThan(20);
  });

  it("the list cell and the stat strips agree on every whole-number type", () => {
    const disagree = TYPES.filter(
      (type) =>
        (rawDisplayFractionDigits(type) === 0) !==
        (metricFractionDigits(type) === 0),
    );
    expect(disagree).toEqual([]);
  });

  it("names the readings a person reads in whole units", () => {
    for (const type of [
      "ACTIVITY_STEPS",
      "ACTIVE_ENERGY_BURNED",
      "RESTING_HEART_RATE",
      "BLOOD_PRESSURE_SYS",
      "VISCERAL_FAT",
      "OXYGEN_SATURATION",
      "RESPIRATORY_RATE",
    ]) {
      expect(metricFractionDigits(type)).toBe(0);
    }
    expect(metricFractionDigits("WEIGHT")).toBe(1);
    expect(rawDisplayFractionDigits("WEIGHT")).toBeUndefined();
  });
});

describe("no second whole-number list", () => {
  it("no source file other than integer-types lists the whole-number types", () => {
    // Two lists of the same answer drift; the third one (`vital-precision`)
    // had pulse oximetry whole while the dashboard printed one decimal. The
    // one list itself is the floor: the scan must find it.
    const lists = scanSourceMatches(
      join(process.cwd(), "src"),
      /new Set\(\[[^\]]*"ACTIVITY_STEPS"[^\]]*"FLIGHTS_CLIMBED"/g,
      {
        fileFloor: 1400,
        matchFloor: 1,
        stripComments: true,
        include: (rel) =>
          !rel.startsWith("generated/") && !rel.includes("__tests__"),
      },
    );
    expect(lists.map((m) => m.file)).toEqual([
      "lib/measurements/integer-types.ts",
    ]);
  });

  it("no set named for precision lists a whole-number type outside its two homes", () => {
    // A list of vitals alone (pulse, SpO2) would slip the steps-first match
    // above; what every such list had in common is its name.
    const named = scanSourceMatches(
      join(process.cwd(), "src"),
      /(?:const|let)\s+\w*(?:whole|integer|decimal|precision|fraction|digits)\w*\s*(?::[^=]*)?=\s*new Set(?:<[^>]*>)?\(\s*\[[^\]]*\]/gi,
      {
        fileFloor: 1400,
        matchFloor: 2,
        stripComments: true,
        include: (rel) =>
          !rel.startsWith("generated/") && !rel.includes("__tests__"),
      },
    ).filter((m) =>
      [...m.text.matchAll(/"([A-Z][A-Z0-9_]+)"/g)].some(([, type]) =>
        isWholeNumberMetric(type),
      ),
    );
    expect([...new Set(named.map((m) => m.file))].sort()).toEqual([
      "lib/measurements/integer-types.ts",
      "lib/measurements/value-domain.ts",
    ]);
  });
});
