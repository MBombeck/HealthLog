import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { typeWords } from "@/lib/measurements/type-words";
import { importLineName, readableSkips } from "../import-names";

describe("import result names", () => {
  it.each(locales)("shows no identifier in %s", (locale) => {
    const { t } = getServerTranslator(locale);
    for (const key of [
      "lab",
      "condition",
      "vaccination",
      "medication",
      "visit",
      "WEIGHT",
      "SOME_NEW_TYPE",
      "HKQuantityTypeIdentifierAppleSleepingWristTemperature",
      "XIAOMI_ACTIVITY_SAMPLE",
    ]) {
      expect(importLineName(key, t)).not.toMatch(/_|Identifier|^[a-z]+\./);
    }
  });

  it("words the identifiers it has no label for", () => {
    expect(typeWords("HKCategoryTypeIdentifierHandwashingEvent")).toBe(
      "Handwashing event",
    );
    expect(typeWords("WALKING_ASYMMETRY")).toBe("Walking asymmetry");
    expect(typeWords("HKQuantityTypeIdentifierUVExposure")).toBe("Uv exposure");
  });

  it("adds up what reads the same and drops a reason with no words", () => {
    const { t } = getServerTranslator("en");
    expect(
      readableSkips(
        [
          { key: "WEIGHT", reason: "upsert_failed", count: 1 },
          { key: "WEIGHT", reason: "idle", count: 2 },
          { key: "WEIGHT", reason: "out_of_range", count: 9 },
        ],
        t,
      ),
    ).toEqual([
      { text: "Weight (value outside the plausible range)", count: 9 },
      { text: "Weight", count: 3 },
    ]);
  });
});
