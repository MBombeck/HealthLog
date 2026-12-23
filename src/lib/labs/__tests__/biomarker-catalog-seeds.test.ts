import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { allMessages, resolveKey } from "@/lib/i18n/shared-resolve";
import {
  BIOMARKER_CATALOG,
  BIOMARKER_PANELS,
  seedHasDescription,
} from "@/lib/labs/biomarker-catalog";

/**
 * A seed is offered in the marker form by its localised name and, on the
 * marker's page, explained by its description. A slug without a name would
 * mint a marker called after its message key, and a seed marked as described
 * without a description would print the key as the explainer.
 */
describe("biomarker catalog seeds", () => {
  it("names every seed in every locale, each name once per locale", () => {
    for (const locale of locales) {
      const names = BIOMARKER_CATALOG.map((seed) =>
        resolveKey(allMessages[locale], `labs.catalog.${seed.slug}`),
      );
      expect(
        names.filter((name) => !name),
        `${locale} is missing a seed name`,
      ).toEqual([]);
      expect(new Set(names).size, `${locale} repeats a seed name`).toBe(
        BIOMARKER_CATALOG.length,
      );
    }
  });

  it("has a description exactly where the catalog says there is one", () => {
    let described = 0;
    for (const seed of BIOMARKER_CATALOG) {
      for (const locale of locales) {
        const text = resolveKey(
          allMessages[locale],
          `labs.catalog.desc.${seed.slug}`,
        );
        expect(Boolean(text), `${locale} desc.${seed.slug}`).toBe(
          seedHasDescription(seed),
        );
      }
      if (seedHasDescription(seed)) described += 1;
    }
    expect(described).toBeGreaterThan(0);
    expect(described).toBeLessThan(BIOMARKER_CATALOG.length);
  });

  it("puts every seed in a listed panel and offers the eye and hearing tests", () => {
    const panels = new Set<string>(BIOMARKER_PANELS);
    for (const seed of BIOMARKER_CATALOG) {
      expect(panels.has(seed.panel), seed.slug).toBe(true);
    }
    const inPanel = (panel: string) =>
      BIOMARKER_CATALOG.filter((seed) => seed.panel === panel);
    // Acuity, sphere, cylinder, axis and ADD for each eye, PD for both
    // eyes and for each.
    expect(inPanel("vision")).toHaveLength(13);
    // Six audiogram frequencies for each ear.
    expect(inPanel("hearing")).toHaveLength(12);
    for (const seed of inPanel("hearing")) {
      expect(seed.unit).toBe("dB HL");
    }
  });
});
