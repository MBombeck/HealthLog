/**
 * The list of side effects one medication offers, as the server resolves it
 * for the web and the apps: which set a medication gets, what stands in it,
 * and that every word of it exists in every shipped language.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  MedicationSideEffectCategory,
  MedicationSideEffectEntry,
} from "@/generated/prisma/enums";
import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

import {
  SIDE_EFFECT_CATEGORY_LABEL_KEYS,
  resolveSideEffectTaxonomy,
  sideEffectEntryLabel,
  sideEffectSeverityLabel,
} from "../resolve-taxonomy";
import {
  SIDE_EFFECT_CATEGORY_ORDER,
  SIDE_EFFECT_ENTRIES_BY_CATEGORY,
} from "../taxonomy";

const en = () => getServerTranslator("en").t;

const TABLET = { treatmentClass: "GENERIC", deliveryForm: "ORAL" };
const INJECTION = { treatmentClass: "GENERIC", deliveryForm: "INJECTION" };
const GLP1_INJECTION = { treatmentClass: "GLP1", deliveryForm: "INJECTION" };
const GLP1_TABLET = { treatmentClass: "GLP1", deliveryForm: "ORAL" };

const COMMON = [
  "NAUSEA",
  "VOMITING",
  "DIARRHEA",
  "CONSTIPATION",
  "ABDOMINAL_PAIN",
  "DIZZINESS",
  "LOW_ENERGY",
  "HEADACHE",
  "SKIN_REACTION",
  "OTHER",
];

type Taxonomy = ReturnType<typeof resolveSideEffectTaxonomy>;
const shape = (taxonomy: Taxonomy) =>
  taxonomy.groups.map((g) => [g.key, g.label, g.entries.map((e) => e.entry)]);

describe("the list a medication offers", () => {
  it("offers ten common entries, without a group header, for a tablet", () => {
    const taxonomy = resolveSideEffectTaxonomy(TABLET, en());
    expect(taxonomy.set).toBe("general");
    expect(shape(taxonomy)).toEqual([["COMMON", null, COMMON]]);
    expect(taxonomy.groups[0]!.entries.map((e) => e.label)).toEqual([
      "Nausea",
      "Vomiting",
      "Diarrhea",
      "Constipation",
      "Abdominal pain",
      "Dizziness",
      "Low energy",
      "Headache",
      "Skin reaction",
      "Other",
    ]);
  });

  it("adds the injection-site group for an injection", () => {
    const taxonomy = resolveSideEffectTaxonomy(INJECTION, en());
    expect(taxonomy.set).toBe("general");
    expect(shape(taxonomy)).toEqual([
      ["COMMON", null, COMMON],
      [
        "INJECTION_SITE",
        "Injection site",
        [
          "INJECTION_REDNESS",
          "INJECTION_SWELLING",
          "INJECTION_BRUISING",
          "INJECTION_INDURATION",
        ],
      ],
    ]);
  });

  it("keeps the 22 GLP-1 entries in their five groups and puts skin reaction and Other last, tablet or injection", () => {
    const expected = SIDE_EFFECT_CATEGORY_ORDER.map((c) => [
      c,
      SIDE_EFFECT_ENTRIES_BY_CATEGORY[c],
    ]);
    for (const medication of [GLP1_INJECTION, GLP1_TABLET]) {
      const taxonomy = resolveSideEffectTaxonomy(medication, en());
      expect(taxonomy.set).toBe("glp1");
      expect(
        taxonomy.groups.map((g) => [g.key, g.entries.map((e) => e.entry)]),
      ).toEqual(expected);
      expect(taxonomy.groups.flatMap((g) => g.entries)).toHaveLength(24);
      expect(taxonomy.groups.at(-1)).toMatchObject({
        key: "GENERAL",
        entries: [{ entry: "SKIN_REACTION" }, { entry: "OTHER" }],
      });
      expect(taxonomy.groups.every((g) => g.label !== null)).toBe(true);
    }
  });

  it("asks for a note for Other and for nothing else", () => {
    for (const medication of [TABLET, INJECTION, GLP1_INJECTION]) {
      for (const group of resolveSideEffectTaxonomy(medication, en()).groups) {
        for (const entry of group.entries) {
          expect(entry.noteRequired, entry.entry).toBe(entry.entry === "OTHER");
        }
      }
    }
  });

  it("names the five severity steps and the note length", () => {
    const taxonomy = resolveSideEffectTaxonomy(TABLET, en());
    expect(taxonomy.severity).toEqual([
      { value: 1, label: "Mild" },
      { value: 2, label: "Moderate" },
      { value: 3, label: "Significant" },
      { value: 4, label: "Severe" },
      { value: 5, label: "Very severe" },
    ]);
    expect(taxonomy.noteMaxLength).toBe(280);
  });
});

describe("the words behind it", () => {
  const labels = new Map<string, string[]>();
  beforeAll(() => {
    for (const locale of locales) {
      const { t } = getServerTranslator(locale);
      labels.set(locale, [
        ...Object.values(MedicationSideEffectEntry).map((e) =>
          sideEffectEntryLabel(e, t),
        ),
        ...Object.values(MedicationSideEffectCategory).map((c) =>
          t(SIDE_EFFECT_CATEGORY_LABEL_KEYS[c]),
        ),
        ...[1, 2, 3, 4, 5].map((s) => sideEffectSeverityLabel(s, t)),
      ]);
    }
  });

  it.each([...locales])("exist in %s for every stored code", (locale) => {
    const words = labels.get(locale)!;
    expect(words).toHaveLength(24 + 6 + 5);
    for (const word of words) {
      expect(word.trim()).not.toBe("");
      expect(word).not.toContain("medications.sideEffects");
    }
    if (locale !== "en") {
      // The two new names are translated, not the English fallback.
      const english = labels.get("en")!;
      const at = Object.values(MedicationSideEffectEntry).indexOf(
        "SKIN_REACTION",
      );
      expect(words[at]).not.toBe(english[at]);
      expect(words[at + 1]).not.toBe(english[at + 1]);
    }
  });
});
