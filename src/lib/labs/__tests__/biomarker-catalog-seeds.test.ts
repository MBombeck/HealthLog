import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { allMessages, resolveKey } from "@/lib/i18n/shared-resolve";
import {
  BIOMARKER_CATALOG,
  BIOMARKER_PANELS,
  seedHasDescription,
} from "@/lib/labs/biomarker-catalog";
import { catalogKeyForName, matchAnalyteKey } from "@/lib/labs/analyte-match";

/**
 * A seed is offered in the marker form by its localised name and, on the
 * marker's page, explained by its description. A slug without a name would
 * mint a marker called after its message key, and a seed marked as described
 * without a description would print the key as the explainer.
 */
/** What a language calls a value measured before eating. */
const FASTING: Record<(typeof locales)[number], string> = {
  en: "fasting",
  de: "nüchtern",
  fr: "à jeun",
  es: "en ayunas",
  it: "a digiuno",
  pl: "na czczo",
  ko: "공복",
  nl: "nuchter",
  "pt-BR": "em jejum",
  ru: "натощак",
  tr: "açlık",
  "zh-CN": "空腹",
};

describe("biomarker catalog seeds", () => {
  it("says fasting in every locale, since the bounds hold only then", () => {
    for (const locale of locales) {
      for (const slug of ["fasting-glucose", "fasting-insulin"]) {
        const name = resolveKey(allMessages[locale], `labs.catalog.${slug}`);
        expect(name?.toLowerCase(), `${locale} ${slug}`).toContain(
          FASTING[locale],
        );
      }
    }
  });

  it("keeps the high-sensitivity CRP apart from the standard one", () => {
    for (const locale of locales) {
      const name = resolveKey(allMessages[locale], "labs.catalog.hs-crp")!;
      expect(catalogKeyForName(name), locale).toBe("hs-crp");
    }
    expect(catalogKeyForName("СРБ")).toBe("crp");
    expect(catalogKeyForName("С-реактивный белок")).toBe("crp");
  });

  it("still knows a marker made under a seed's earlier Russian name", () => {
    expect(catalogKeyForName("Глюкоза")).toBe("fasting-glucose");
    expect(matchAnalyteKey({ name: "Глюкоза", unit: "mmol/L" })).toBe(
      "fasting-glucose",
    );
    expect(catalogKeyForName("Инсулин")).toBe("fasting-insulin");
    expect(catalogKeyForName("СРБ (С-реактивный белок)")).toBe("hs-crp");
  });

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
