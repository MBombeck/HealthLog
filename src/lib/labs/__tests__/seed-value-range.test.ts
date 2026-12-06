import { describe, expect, it } from "vitest";

import { allMessages, resolveKey } from "@/lib/i18n/shared-resolve";
import { locales } from "@/lib/i18n/config";
import { seedValueRange } from "@/lib/labs/analyte-match";
import { BIOMARKER_CATALOG } from "@/lib/labs/biomarker-catalog";
import { valueRangeRefusal } from "@/lib/labs/value-range-refusal";

const name = (locale: (typeof locales)[number], slug: string) =>
  String(resolveKey(allMessages[locale], `labs.catalog.${slug}`));

describe("eye test value ranges (#1786)", () => {
  it("gives the axis, ADD and PD templates their prescription ranges", () => {
    const range = (slug: string) =>
      BIOMARKER_CATALOG.find((s) => s.slug === slug)?.valueRange;
    expect(range("axis-right")).toEqual({ min: 0, max: 180 });
    expect(range("axis-left")).toEqual({ min: 0, max: 180 });
    expect(range("add-right")).toEqual({ min: 0.25, max: 4 });
    expect(range("add-left")).toEqual({ min: 0.25, max: 4 });
    expect(range("pd")).toEqual({ min: 40, max: 80 });
    expect(range("pd-right")).toEqual({ min: 20, max: 40 });
    expect(range("pd-left")).toEqual({ min: 20, max: 40 });
    // A range is never empty or upside down.
    for (const seed of BIOMARKER_CATALOG) {
      if (seed.valueRange) {
        expect(seed.valueRange.min, seed.slug).toBeLessThan(
          seed.valueRange.max,
        );
      }
    }
  });

  it("finds the range by the marker's name in every language", () => {
    for (const locale of locales) {
      expect(seedValueRange(name(locale, "axis-left")), locale).toEqual({
        min: 0,
        max: 180,
      });
      expect(seedValueRange(name(locale, "pd")), locale).toEqual({
        min: 40,
        max: 80,
      });
    }
    expect(seedValueRange("LDL Cholesterol")).toBeNull();
    expect(seedValueRange("My own marker")).toBeNull();
  });

  it("refuses a value outside the range and keeps one inside", async () => {
    const axis = name("en", "axis-right");
    expect(valueRangeRefusal(axis, 0)).toBeNull();
    expect(valueRangeRefusal(axis, 180)).toBeNull();
    const refused = valueRangeRefusal(axis, 181);
    expect(refused?.status).toBe(422);
    const body = await refused!.json();
    expect(body.meta).toMatchObject({
      errorCode: "labs.value.outOfRange",
      min: 0,
      max: 180,
    });
    expect(valueRangeRefusal(name("de", "add-left"), 0)).not.toBeNull();
    expect(valueRangeRefusal(name("de", "add-left"), 2.5)).toBeNull();
    expect(valueRangeRefusal(name("en", "pd-right"), 63)).not.toBeNull();
    expect(valueRangeRefusal(name("en", "pd"), 63)).toBeNull();
    // A marker without a range takes any value.
    expect(valueRangeRefusal("Sphere, right eye", -12)).toBeNull();
  });
});
