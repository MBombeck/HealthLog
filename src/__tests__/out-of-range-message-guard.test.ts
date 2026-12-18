/**
 * A value refused as out of range names the band it had to sit in, in its
 * metric's unit. The generic CSV import answered "value outside the
 * plausible range", the JSON import "Wert ausserhalb des plausiblen
 * Bereichs" (in German, whatever the reader's language), the reading form
 * "Value out of plausible range": none of them said what the range was, so a
 * column of body fat in kilograms, or of weight in pounds, read as a broken
 * file instead of as the unit slip it was.
 *
 * One builder words it: `expectedRange` / `outOfRangeMessage`
 * (`src/lib/measurements/value-ranges.ts`) on the server, and
 * `expectedRangeText` on the client, which the imports' refused rows carry
 * the band to. Frozen here:
 *   - every band names its unit, or none for a score;
 *   - no source file words its own out-of-range refusal;
 *   - the CSV parser hands the band to the refused row.
 */
import { describe, expect, it } from "vitest";

import { parseCsvMeasurements } from "@/lib/import/csv-measurements";
import {
  expectedRange,
  outOfRangeMessage,
  VALUE_RANGES,
} from "@/lib/measurements/value-ranges";

import { scanSourceMatches } from "./helpers/source-files";

describe("an out-of-range refusal", () => {
  it("names the band and its unit for every type with a band", () => {
    for (const type of Object.keys(VALUE_RANGES)) {
      const range = expectedRange(type)!;
      const message = outOfRangeMessage(type);
      expect(message).toContain(`${range.min} and ${range.max}`);
      if (range.unit) expect(message).toContain(range.unit);
      expect(message).toContain(type);
    }
    expect(outOfRangeMessage("WEIGHT")).toBe(
      "Value must be between 1 and 500 kg for WEIGHT",
    );
    expect(expectedRange("BODY_FAT")).toEqual({ min: 1, max: 80, unit: "%" });
    expect(expectedRange("VISCERAL_FAT")?.unit).toBeNull();
    expect(expectedRange("BODY_TEMPERATURE")?.unit).toBe("°C");
  });

  it("is worded nowhere else", () => {
    const own = scanSourceMatches(
      "src",
      /(?:out of|outside)(?: the)? plausible range|plausiblen Bereich/gi,
      {
        fileFloor: 500,
        matchFloor: 1,
        stripComments: true,
        include: (rel) =>
          !rel.startsWith("generated/") &&
          !/(^|\/)__tests__\//.test(rel) &&
          !rel.endsWith(".test.ts"),
      },
    );
    expect(
      own
        .filter((m) => m.file !== "lib/measurements/value-ranges.ts")
        .map((m) => `${m.file}:${m.line} ${m.text}`),
    ).toEqual([]);
  });

  it("travels with the CSV import's refused row", () => {
    const out = parseCsvMeasurements(
      "type,value,unit,measuredAt\nBODY_FAT,95,%,2026-05-01T08:00:00Z\n",
      { now: Date.parse("2026-06-01T00:00:00Z") },
    );
    expect(out.rows[0]).toEqual({
      line: 2,
      status: "skipped",
      reason: "value_out_of_range",
      expected: { type: "BODY_FAT", min: 1, max: 80, unit: "%" },
    });
  });
});
