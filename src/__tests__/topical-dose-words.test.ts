import { describe, expect, it } from "vitest";

import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import {
  DOSE_ACTION_TERM,
  DOSE_STATE_TERM,
  TOPICAL_TERM,
  doseTranslator,
} from "@/lib/medications/dose-state/terms";

import { readSourceFolder } from "./helpers/source-files";

/**
 * A medication applied to the skin is applied, not taken (#2278). The verb is
 * picked in one place, `doseTranslator`, and these cases keep every surface
 * that names a dose on it.
 */
const PARAM = /\{(\w+)[,}]/g;

const files = readSourceFolder("src", {
  floor: 1000,
  include: (rel) => !/(^|\/)(__tests__|generated)\//.test(rel),
}).map(([path, text]) => ({ path, text }));

const bundles = new Map(
  readSourceFolder("messages", {
    floor: locales.length,
    extensions: [".json"],
  }),
);

describe("the words for a medication applied to the skin", () => {
  it.each(locales)(
    "%s has its own words, with the same values",
    async (locale) => {
      const bundle = JSON.parse(bundles.get(`${locale}.json`)!);
      const read = (key: string): string =>
        key.split(".").reduce((node, part) => node?.[part], bundle);
      const params = (text: string) =>
        [...new Set([...text.matchAll(PARAM)].map((m) => m[1]))].sort();
      for (const [usual, topical] of Object.entries(TOPICAL_TERM)) {
        expect(read(topical), `${locale} ${topical}`).toBeTypeOf("string");
        expect(params(read(topical)), `${locale} ${topical}`).toEqual(
          params(read(usual)),
        );
      }
      for (const key of [DOSE_ACTION_TERM.take, DOSE_STATE_TERM.taken]) {
        expect(read(TOPICAL_TERM[key]!)).not.toBe(read(key));
      }
    },
  );

  it("changes nothing for any other form", () => {
    const { t } = getServerTranslator("de");
    for (const form of ["ORAL", "INJECTION", "OTHER", null, undefined]) {
      expect(doseTranslator(t, form)(DOSE_ACTION_TERM.take)).toBe("Einnehmen");
    }
    const cream = doseTranslator(t, "TOPICAL");
    expect(cream(DOSE_ACTION_TERM.take)).toBe("Anwenden");
    expect(cream(DOSE_ACTION_TERM.skip)).toBe("Überspringen");
  });

  it("wraps every card, row and detail page of one medication", () => {
    const hosts = files.filter(({ text }) =>
      /^\s*<(MedicationCard|MedicationTableRowItem|MedicationDetailTabs)( |$)/m.test(
        text,
      ),
    );
    expect(hosts.map((file) => file.path).sort()).toEqual([
      "app/medications/[id]/page.tsx",
      "components/medications/medication-cards-view.tsx",
      "components/medications/medication-table.tsx",
    ]);
    for (const { path, text } of hosts) {
      expect(text, path).toContain("<DoseWords");
    }
  });

  it("goes through the one helper wherever else a dose is named", () => {
    const usual = Object.keys(TOPICAL_TERM).map((key) => `"${key}"`);
    const unworded = files
      .filter(
        ({ path, text }) =>
          // Rendered inside `DoseWords`, which the case above holds.
          !path.startsWith("components/medications/") &&
          path !== "lib/medications/dose-state/terms.ts" &&
          usual.some((key) => text.includes(key)) &&
          !text.includes("doseTranslator("),
      )
      .map((file) => file.path)
      .sort();
    expect(unworded).toEqual([
      // One heatmap for all medications together.
      "components/charts/compliance-heatmap.tsx",
      // The label is on the wire; `wordTopicalAsks` words it for the web.
      "lib/daily/asks.ts",
      "lib/daily/digest.ts",
    ]);
  });
});
