/**
 * The taxonomy module (`SIDE_EFFECT_CATEGORIES` and
 * `SIDE_EFFECT_ENTRIES_BY_CATEGORY`) covers exactly the keys of the Prisma
 * side-effect enums. The Zod schema reads the enum itself, so a new entry
 * needs the schema and the taxonomy. A failure here means the taxonomy half
 * is missing.
 */

import { describe, expect, it } from "vitest";

import {
  MedicationSideEffectCategory,
  MedicationSideEffectEntry,
} from "@/generated/prisma/client";
import {
  SIDE_EFFECT_CATEGORIES,
  SIDE_EFFECT_CATEGORY_ORDER,
  SIDE_EFFECT_ENTRIES_BY_CATEGORY,
} from "../taxonomy";

function sortedKeys<T extends string>(keys: readonly T[]): T[] {
  return [...keys].sort();
}

describe("side-effect taxonomy drift guard", () => {
  it("compares populated keysets, not two empty ones", () => {
    // Every check below is an equality, and two empty sets are equal. A
    // mocked or mis-resolved enum would pass all of them on nothing.
    expect(Object.values(MedicationSideEffectCategory).length).toBe(6);
    expect(Object.values(MedicationSideEffectEntry).length).toBe(24);
  });

  describe("category keysets", () => {
    it("taxonomy category order equals Prisma enum categories", () => {
      const prisma = Object.values(MedicationSideEffectCategory);
      expect(sortedKeys(SIDE_EFFECT_CATEGORY_ORDER)).toEqual(
        sortedKeys(prisma),
      );
    });

    it("entries-by-category covers every Prisma category", () => {
      const prisma = Object.values(MedicationSideEffectCategory);
      const grouping = Object.keys(SIDE_EFFECT_ENTRIES_BY_CATEGORY);
      expect(sortedKeys(grouping)).toEqual(sortedKeys(prisma));
    });
  });

  describe("entry keysets", () => {
    it("taxonomy SIDE_EFFECT_CATEGORIES covers every Prisma entry", () => {
      const prisma = Object.values(MedicationSideEffectEntry);
      const taxonomy = Object.keys(SIDE_EFFECT_CATEGORIES);
      expect(sortedKeys(taxonomy)).toEqual(sortedKeys(prisma));
    });

    it("SIDE_EFFECT_ENTRIES_BY_CATEGORY covers every Prisma entry exactly once", () => {
      const fromGrouping = Object.values(SIDE_EFFECT_ENTRIES_BY_CATEGORY)
        .flat()
        .sort();
      const prisma = sortedKeys(Object.values(MedicationSideEffectEntry));
      expect(fromGrouping).toEqual(prisma);
    });
  });

  describe("category-for-entry agreement", () => {
    it("every entry in SIDE_EFFECT_CATEGORIES maps to a known category", () => {
      for (const category of Object.values(SIDE_EFFECT_CATEGORIES)) {
        expect(Object.values(MedicationSideEffectCategory)).toContain(category);
      }
    });

    it("grouping-side and map-side agree on every (entry, category) pair", () => {
      for (const [category, entries] of Object.entries(
        SIDE_EFFECT_ENTRIES_BY_CATEGORY,
      )) {
        for (const entry of entries) {
          expect(SIDE_EFFECT_CATEGORIES[entry]).toBe(category);
        }
      }
    });
  });
});
