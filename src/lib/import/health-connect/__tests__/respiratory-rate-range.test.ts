/**
 * Respiratory rate from Health Connect, in the unit it arrives in, against
 * the band it has to pass, and how a refused one shows on the log line.
 *
 * `RespiratoryRateRecord.rate` is breaths per minute, a double, and Health
 * Connect admits 0-1000, so a value our band refuses reaches us. The log
 * line names the type and the span of what was refused, so the next report
 * of skipped readings shows what came in.
 */
import { describe, expect, it } from "vitest";

import { INSTANT_SPECS } from "@/lib/import/health-connect/mapper";
import {
  HC_REFUSED_VALUES_META_KEY,
  foldRefusedValues,
  noteRefusedValues,
} from "@/lib/import/health-connect/refused-values";
import { eventStorage } from "@/lib/logging/context";
import { WideEventBuilder } from "@/lib/logging/event-builder";
import { classifyRangeRejection } from "@/lib/measurements/plausibility-gate";

const spec = INSTANT_SPECS.find(
  (s) => s.table === "respiratory_rate_record_table",
)!;

/** The value one record with this `rate` lands as, or null when refused. */
function landed(rate: number): number | null {
  const rows = spec.map({ rate });
  expect(rows).toHaveLength(1);
  const { type, value } = rows[0]!;
  expect(type).toBe("RESPIRATORY_RATE");
  return classifyRangeRejection(type, value) === null ? value : null;
}

describe("Health Connect respiratory rate", () => {
  it("is read as breaths per minute, unscaled", () => {
    expect(spec.columns).toEqual(["rate"]);
    expect(spec.map({ rate: 14.5 })).toEqual([
      { type: "RESPIRATORY_RATE", value: 14.5 },
    ]);
  });

  it.each([3, 4, 5.8, 8, 12.4, 17.25, 25, 42, 60])(
    "keeps a sample of %f/min",
    (rate) => {
      expect(landed(rate)).toBe(rate);
    },
  );

  it.each([
    [0, "below_min"],
    [1.5, "below_min"],
    [2.9, "below_min"],
    [60.5, "above_max"],
    [840, "above_max"],
    [1000, "above_max"],
  ] as const)("refuses %f/min (%s)", (rate, direction) => {
    expect(landed(rate)).toBeNull();
    expect(classifyRangeRejection("RESPIRATORY_RATE", rate)).toEqual({
      type: "RESPIRATORY_RATE",
      direction,
    });
  });

  it("maps no row for a value that is not a number", () => {
    expect(spec.map({ rate: Number.NaN })).toEqual([]);
    expect(spec.map({ rate: "14" })).toEqual([]);
  });
});

describe("refused values on the log line", () => {
  it("folds count, lowest and highest per type", () => {
    expect(
      foldRefusedValues(undefined, [
        { type: "RESPIRATORY_RATE", value: 0 },
        { type: "RESPIRATORY_RATE", value: 840 },
        { type: "RESPIRATORY_RATE", value: 1.5 },
        { type: "OXYGEN_SATURATION", value: 12 },
      ]),
    ).toEqual({
      RESPIRATORY_RATE: { count: 3, min: 0, max: 840 },
      OXYGEN_SATURATION: { count: 1, min: 12, max: 12 },
    });
  });

  it("merges with what the event already holds, without changing it", () => {
    const prior = { RESPIRATORY_RATE: { count: 2, min: 1, max: 2 } };
    expect(
      foldRefusedValues(prior, [{ type: "RESPIRATORY_RATE", value: 70 }]),
    ).toEqual({ RESPIRATORY_RATE: { count: 3, min: 1, max: 70 } });
    expect(prior).toEqual({ RESPIRATORY_RATE: { count: 2, min: 1, max: 2 } });
  });

  it("lands on the ambient event across calls, and nowhere outside one", () => {
    expect(() =>
      noteRefusedValues([{ type: "RESPIRATORY_RATE", value: 0 }]),
    ).not.toThrow();
    const event = new WideEventBuilder("http");
    eventStorage.run(event, () => {
      noteRefusedValues([]);
      noteRefusedValues([{ type: "RESPIRATORY_RATE", value: 0 }]);
      noteRefusedValues([{ type: "RESPIRATORY_RATE", value: 75 }]);
    });
    expect(event.toJSON().meta?.[HC_REFUSED_VALUES_META_KEY]).toEqual({
      RESPIRATORY_RATE: { count: 2, min: 0, max: 75 },
    });
  });
});
