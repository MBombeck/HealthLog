/**
 * A derived cell that names its inputs survives a measurement write of
 * other types (`cell-inputs.ts`). That is only safe while each listed
 * compute reads exactly those types, so its own source may name no other
 * measurement type, and a type-generic engine may name none at all.
 */
import { describe, expect, it } from "vitest";

import { MeasurementType } from "@/generated/prisma/client";
import {
  DERIVED_CELL_INPUT_SOURCES,
  derivedCellInputs,
} from "@/lib/insights/derived/cell-inputs";
import type { DerivedMetricId } from "@/lib/insights/derived/registry";

import { readSource } from "./helpers/source-files";

const TYPES = Object.values(MeasurementType) as string[];
const GENERIC = new Set(["baseline.ts", "same-time-baseline.ts"]);

function namedTypes(file: string): string[] {
  const text = readSource(`src/lib/insights/derived/${file}`, "export");
  return TYPES.filter((type) => text.includes(`"${type}"`));
}

describe("derived cells that name their inputs", () => {
  const byFile = new Map<string, DerivedMetricId[]>();
  for (const [metric, file] of Object.entries(DERIVED_CELL_INPUT_SOURCES)) {
    byFile.set(file!, [
      ...(byFile.get(file!) ?? []),
      metric as DerivedMetricId,
    ]);
  }

  it("lists a source for every metric it declares", () => {
    expect(byFile.size).toBeGreaterThan(5);
  });

  for (const [file, metrics] of byFile) {
    it(`${file} reads no type its cells do not name`, () => {
      const named = namedTypes(file);
      if (GENERIC.has(file)) {
        // The engine reads the one type it is asked about.
        expect(named).toEqual([]);
        return;
      }
      const declared = new Set(
        metrics.flatMap((metric) => derivedCellInputs(metric, null) ?? []),
      );
      expect(named.length).toBeGreaterThan(0);
      expect(named.filter((type) => !declared.has(type))).toEqual([]);
    });
  }

  it("names nothing for the composites, which read across types", () => {
    for (const metric of [
      "READINESS",
      "SLEEP_SCORE",
      "COINCIDENT_DEVIATION",
      "TRAJECTORY",
      "HEALTH_SCORE",
    ] as const) {
      expect(derivedCellInputs(metric, "RESTING_HEART_RATE")).toBeNull();
    }
  });
});
