import { describe, expect, it } from "vitest";

import {
  MEASUREMENT_TYPE_COLORS,
  measurementSeriesColor,
  seriesColorsFor,
} from "../measurement-type-colors";

describe("measurement family colours", () => {
  it("every type carries one family token, in the list's class shape", () => {
    const entries = Object.entries(MEASUREMENT_TYPE_COLORS);
    expect(entries.length).toBeGreaterThan(100);
    for (const [type, classes] of entries) {
      expect(classes, type).toMatch(
        /^bg-chart-([1-5])\/10 text-chart-\1 dark:bg-chart-\1\/20$/,
      );
    }
  });

  it("a chart reads the token the list shows", () => {
    expect(measurementSeriesColor("WEIGHT")).toBe("var(--chart-1)");
    expect(measurementSeriesColor("ACTIVITY_STEPS")).toBe("var(--chart-2)");
    expect(measurementSeriesColor("RESTING_HEART_RATE")).toBe("var(--chart-3)");
    expect(measurementSeriesColor("SLEEP_DURATION")).toBe("var(--chart-4)");
    expect(measurementSeriesColor("BODY_TEMPERATURE")).toBe("var(--chart-4)");
    expect(measurementSeriesColor("PULSE")).toBe("var(--chart-5)");
  });

  it("a type without a family is the ink", () => {
    expect(measurementSeriesColor("NOT_A_TYPE")).toBe("var(--chart-1)");
  });

  it("a repeated family takes the ink, then the meta grey", () => {
    expect(
      seriesColorsFor(["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"]),
    ).toEqual(["var(--chart-3)", "var(--chart-1)"]);
    expect(seriesColorsFor(["PULSE", "RESTING_HEART_RATE"])).toEqual([
      "var(--chart-5)",
      "var(--chart-3)",
    ]);
    expect(seriesColorsFor(["WEIGHT", "MUSCLE_MASS", "FAT_FREE_MASS"])).toEqual(
      ["var(--chart-1)", "var(--muted-foreground)", "var(--muted-foreground)"],
    );
  });
});
