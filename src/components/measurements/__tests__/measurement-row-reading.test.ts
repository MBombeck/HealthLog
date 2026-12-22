/**
 * A list row, a day total and the samples under it print their reading
 * through one rule: the reader's notation, the reader's unit, the precision
 * the unit is read at. The drill-down under a day total printed the raw
 * stored number with a full stop and the storage unit ("812.3456 m") under a
 * total in another notation.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder } from "@/__tests__/helpers/source-files";
import type { UnitDisplay } from "@/hooks/use-unit-display";
import { makeFormatters } from "@/lib/format-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  applyDisplayTransform,
  getDisplayTransform,
  hasDisplayTransform,
  invertDisplayTransform,
  type UnitPreference,
} from "@/lib/measurements/display-transform";
import { getUnitForType } from "@/lib/measurements/unit-map";

import { rowDisplayFor } from "../list/use-measurement-row-display";

function display(preference: UnitPreference) {
  const transformFor = (type: string) => getDisplayTransform(type, preference);
  const unitDisplay: UnitDisplay = {
    preference,
    glucoseUnit: "mg/dL",
    transformFor,
    toDisplay: (type, raw) => applyDisplayTransform(raw, transformFor(type)),
    fromDisplay: (type, shown) =>
      invertDisplayTransform(shown, transformFor(type)),
    toDisplayDelta: (_type, delta) => delta,
    unitFor: (type) => transformFor(type).displayUnit,
    decimalsFor: (type) => transformFor(type).decimals,
    isTransformed: (type) => hasDisplayTransform(type),
  };
  return rowDisplayFor("mg/dL", unitDisplay);
}

const de = makeFormatters("de", "UTC", "AUTO", "AUTO");
const { t } = getServerTranslator("de");
const row = (type: string, value: number) => ({
  type,
  value,
  unit: getUnitForType(type),
});

describe("rowReading", () => {
  it("prints a distance sample in the reader's unit and notation", () => {
    const reading = display("metric").rowReading(
      row("WALKING_RUNNING_DISTANCE", 812.3456),
      de,
      t,
    );
    expect(reading).toEqual({ value: "0,81", unit: "km" });
    const imperial = display("imperial").rowReading(
      row("WALKING_RUNNING_DISTANCE", 812.3456),
      de,
      t,
    );
    expect(imperial).toEqual({ value: "0,50", unit: "mi" });
  });

  it("keeps a distance day total's decimals instead of a whole number", () => {
    const total = display("metric").rowReading(
      row("WALKING_RUNNING_DISTANCE", 5230),
      de,
      t,
      true,
    );
    expect(total).toEqual({ value: "5,23", unit: "km" });
  });

  it("prints counts whole, with grouping, under their translated unit", () => {
    const steps = display("metric").rowReading(
      row("ACTIVITY_STEPS", 9688.6),
      de,
      t,
    );
    expect(steps.value).toBe("9.689");
    expect(steps.unit).toBe(t("insights.units.steps"));
    const energy = display("metric").rowReading(
      row("ACTIVE_ENERGY_BURNED", 551.04),
      de,
      t,
    );
    expect(energy.value).toBe("551");
  });

  it("keeps a single reading's stored precision and a total in its stored unit whole", () => {
    const d = display("metric");
    expect(d.rowReading(row("WEIGHT", 78.45), de, t).value).toBe("78,45");
    expect(d.rowReading(row("CYCLING_DISTANCE", 25000.4), de, t, true)).toEqual(
      { value: "25.000", unit: "m" },
    );
  });

  it("prints a sample under an unconverted day total as whole as the total", () => {
    const sample = display("metric").rowReading(
      row("CYCLING_DISTANCE", 812.346),
      de,
      t,
      true,
    );
    expect(sample).toEqual({ value: "812", unit: "m" });
  });
});

describe("the day drill-down reads its samples like the day total", () => {
  it("passes the total flag for every sample", () => {
    const [[, text]] = readSourceFolder("src/components/measurements/list", {
      floor: 1,
      include: (rel) => rel === "day-drill-down.tsx",
    });
    expect(text).toMatch(/rowReading\(\s*s,\s*fmt,\s*t,\s*true\s*\)/);
  });
});

describe("the list surfaces print readings through rowReading", () => {
  it("no list file splices a raw value beside a unit", () => {
    const files = readSourceFolder("src/components/measurements/list", {
      floor: 10,
      include: (rel) => !rel.includes("__tests__"),
    });
    expect(files.map(([rel]) => rel)).toContain("day-drill-down.tsx");
    const offenders = files
      .filter(([, text]) => /\$\{\s*(?:s|m|row|sample)\.value\s*\}/.test(text))
      .map(([rel]) => rel);
    expect(offenders).toEqual([]);
  });
});
