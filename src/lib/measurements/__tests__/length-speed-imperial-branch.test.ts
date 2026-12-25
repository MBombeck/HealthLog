/**
 * GUARD: every length, distance and speed type has an imperial branch.
 *
 * Only waist, walking speed and walking distance had one, so a reader on
 * imperial units saw a cycling day in metres, a six-minute walk in metres and
 * a stair speed in m/s while the walking distance beside them read in miles.
 * A type stored in one of these units either converts or is listed here with
 * the reason it stays in SI.
 */
import { describe, expect, it } from "vitest";

import { MeasurementType } from "@/generated/prisma/client";
import {
  applyDisplayTransform,
  getDisplayTransform,
  hasDisplayTransform,
} from "@/lib/measurements/display-transform";
import { getUnitForType } from "@/lib/measurements/unit-map";

const SI_LENGTH_OR_SPEED = new Set(["m", "cm", "km", "m/s"]);

const STAYS_SI: Record<string, string> = {
  PULSE_WAVE_VELOCITY:
    "arterial stiffness is read in m/s in every clinical convention, imperial included",
};

const TYPES = (Object.values(MeasurementType) as string[]).filter((type) =>
  SI_LENGTH_OR_SPEED.has(getUnitForType(type)),
);

describe("length and speed types convert for an imperial reader", () => {
  it("finds the stored lengths and speeds (an empty sweep proves nothing)", () => {
    expect(TYPES.length).toBeGreaterThanOrEqual(12);
  });

  it("each has a transform, or a stated reason to stay in SI", () => {
    const missing = TYPES.filter(
      (type) => !hasDisplayTransform(type) && !(type in STAYS_SI),
    );
    expect(missing).toEqual([]);
  });

  it("the metric branch shows the stored number in the stored unit", () => {
    for (const type of TYPES.filter(hasDisplayTransform)) {
      const metric = getDisplayTransform(type, "metric");
      const imperial = getDisplayTransform(type, "imperial");
      expect(imperial.displayUnit).not.toBe(metric.displayUnit);
      if (
        type === "WALKING_RUNNING_DISTANCE" ||
        type === "WHEELCHAIR_DISTANCE" ||
        type === "WALKING_SPEED" ||
        type === "WAIST_CIRCUMFERENCE"
      )
        continue;
      expect(metric.factor).toBe(1);
      expect(metric.displayUnit).toBe(getUnitForType(type));
    }
  });

  it("converts at the right scale", () => {
    const shown = (type: string, raw: number) =>
      applyDisplayTransform(raw, getDisplayTransform(type, "imperial"));
    expect(shown("CYCLING_DISTANCE", 16093.44)).toBe(10);
    expect(shown("SIX_MINUTE_WALK_DISTANCE", 500)).toBe(1640);
    expect(shown("WALKING_STEP_LENGTH", 0.762)).toBe(30);
    expect(shown("RUNNING_SPEED", 4.4704)).toBe(10);
    expect(shown("STAIR_ASCENT_SPEED", 0.3048)).toBe(1);
    expect(shown("RUNNING_VERTICAL_OSCILLATION", 7.62)).toBe(3);
  });
});
