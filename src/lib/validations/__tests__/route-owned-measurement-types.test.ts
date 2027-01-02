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
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  readSourceText,
  stripComments,
  walkSourceFiles,
} from "@/__tests__/helpers/source-files";
import { parseCsvMeasurements } from "@/lib/import/csv-measurements";
import { jsonImportMeasurementSchema } from "@/lib/import/json/schema";
import {
  createBatchMeasurementSchema,
  createMeasurementSchema,
  ROUTE_OWNED_MEASUREMENT_TYPES,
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

/**
 * No other path may name a route-owned type: a vendor mapping (Health
 * Connect, Withings, Garmin, FHIR, the MCP tools, Telegram) that produced one
 * would write a row the night card and the start page cannot see. So every
 * source file whose code names one of the types (or the constant that spells
 * the rating's) is listed here with what it does with it, and none of those
 * is a mapping from a vendor's vocabulary. Comments are ignored; the walk and
 * the match set both carry a floor, so a broken sweep fails.
 */
describe("only the rating's own paths name a route-owned type", () => {
  const NAMED_BY: Readonly<Record<string, string>> = {
    "src/app/api/sleep/rating/route.ts": "the type's own writer",
    "src/lib/sleep/rating-levels.ts": "the constant itself",
    "src/lib/sleep/rating.ts": "the writer and its reads",
    "src/lib/validations/measurement.ts":
      "the type list and the refusal set of the generic paths",
    "src/lib/import/json/schema.ts": "the JSON import's refusal",
    "src/lib/import/json/normalize.ts":
      "takes the rows out of the file for the rating's writer",
    "src/lib/import/json/sleep-ratings.ts": "hands them to the writer",
    "src/lib/export/measurements-restore.ts":
      "a restore re-keys the account's own rows on their night",
    "src/lib/export/restore-same-account.ts":
      "leaves the ratings to the key that restore gives them",
    "src/lib/ai/coach/snapshot-prelude.ts": "reads the ratings",
    "src/lib/openapi/routes/measurements.ts": "describes the type",
    "src/lib/server-features.ts": "describes the feature",
    "src/lib/modules/measurement-scope.ts": "the module that owns the type",
    "src/lib/measurements/categories.ts": "display: category",
    "src/lib/measurements/type-label-key-table.ts": "display: label",
    "src/lib/measurements/type-label-keys.ts": "display: short label",
    "src/lib/measurements/unit-map.ts": "display: unit",
    "src/lib/measurements/value-ranges.ts": "the scale's band",
    "src/lib/personal-records/pr-direction.ts": "no personal best",
    "src/lib/report-selection/catalogue.ts": "the report's sections",
    "src/lib/insights/chart-tokens.ts": "display: chart colour",
    "src/components/insights/sleep/sleep-rating.tsx":
      "display: the name on the rating's own card",
    "src/components/measurements/measurement-list-meta.ts": "display: icon",
    "src/components/measurements/measurement-type-colors.ts": "display: colour",
  };

  const names = [...ROUTE_OWNED_MEASUREMENT_TYPES, "SLEEP_RATING_TYPE"];
  const pattern = new RegExp(`\\b(?:${names.join("|")})\\b`);

  function namingFiles(): string[] {
    const root = process.cwd();
    const out: string[] = [];
    for (const dir of ["src/lib", "src/app", "src/components"]) {
      for (const rel of walkSourceFiles(join(root, dir), { floor: 200 })) {
        if (/(^|\/)__tests__\//.test(rel) || /\.test\.tsx?$/.test(rel)) {
          continue;
        }
        const path = `${dir}/${rel}`;
        const code = stripComments(readSourceText(join(root, path)), path);
        if (pattern.test(code)) out.push(path);
      }
    }
    return out.sort();
  }

  it("finds the files that name the type at all", () => {
    expect(namingFiles().length).toBeGreaterThanOrEqual(15);
  });

  it("finds no file beyond the listed ones", () => {
    expect(namingFiles()).toEqual(Object.keys(NAMED_BY).sort());
  });
});
