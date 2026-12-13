/**
 * The person's own night rating has one writer, `PUT /api/sleep/rating`,
 * which keys the row on the night. The generic write paths (the single and
 * array POST, with or without a bridge token, the CSV import and the JSON
 * import's measurement schema) refuse the type, so no row of it can exist
 * that the night card and the start page cannot see. The JSON import takes
 * the rows of the app's own files out before that schema and hands them to
 * the rating's writer (`src/lib/import/json/sleep-ratings.ts`,
 * `tests/integration/sleep-rating-round-trip.test.ts`).
 */
import { describe, expect, it } from "vitest";

import { parseCsvMeasurements } from "@/lib/import/csv-measurements";
import { jsonImportMeasurementSchema } from "@/lib/import/json/schema";
import {
  createBatchMeasurementSchema,
  createMeasurementSchema,
} from "@/lib/validations/measurement";

const AT = "2026-05-01T08:00:00.000Z";

describe("SLEEP_QUALITY_SELF is written by its own route only", () => {
  it("the single POST refuses it, and still takes a reading of another type", () => {
    expect(
      createMeasurementSchema.safeParse({
        type: "SLEEP_QUALITY_SELF",
        value: 4,
        measuredAt: AT,
      }).success,
    ).toBe(false);
    expect(
      createMeasurementSchema.safeParse({
        type: "WEIGHT",
        value: 80,
        measuredAt: AT,
      }).success,
    ).toBe(true);
  });

  it("the array POST refuses it, as Apple Health too", () => {
    expect(
      createBatchMeasurementSchema.safeParse({
        measurements: [
          {
            type: "SLEEP_QUALITY_SELF",
            value: 4,
            measuredAt: AT,
            source: "APPLE_HEALTH",
          },
        ],
      }).success,
    ).toBe(false);
  });

  it("the JSON import's measurement schema refuses the row", () => {
    expect(
      jsonImportMeasurementSchema.safeParse({
        type: "SLEEP_QUALITY_SELF",
        value: 4,
        unit: "score",
        measuredAt: AT,
      }).success,
    ).toBe(false);
  });

  it("the CSV import skips the row as a type it does not take", () => {
    const out = parseCsvMeasurements(
      [
        "type,value,unit,measuredAt,glucoseContext,notes,externalId",
        `SLEEP_QUALITY_SELF,4,score,${AT},,,`,
      ].join("\n"),
      { now: Date.parse("2026-06-01T00:00:00.000Z") },
    );
    expect(out.rows[0]).toMatchObject({
      status: "skipped",
      reason: "unknown_type",
    });
  });
});
