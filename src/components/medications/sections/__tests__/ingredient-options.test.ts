/**
 * The order of the ingredient choice: by the name the reader sees, never by
 * the catalogue's own order.
 */
import { describe, expect, it } from "vitest";

import { nutrientLabel } from "@/lib/medications/ingredients/composition";
import { NUTRIENT_DEFINITIONS } from "@/lib/nutrients/catalog";

import {
  ingredientOptions,
  type NutrientCatalogEntryDto,
} from "../use-composition";

/** The catalogue as `GET /api/nutrients/catalog` answers it. */
function catalog(locale: string): NutrientCatalogEntryDto[] {
  return NUTRIENT_DEFINITIONS.map((def) => ({
    ...def,
    label: nutrientLabel(def.code, locale),
    inputUnits: [...def.inputUnits],
  }));
}

const names = (locale: string) =>
  ingredientOptions(catalog(locale), locale).map((entry) => entry.label);

function inOrder(all: string[], expected: string[]) {
  expect(all.filter((name) => expected.includes(name))).toEqual(expected);
}

describe("ingredientOptions", () => {
  it("follows the translated name, not the code", () => {
    inOrder(names("de"), ["Calcium", "Eisen", "Jod", "Kupfer", "Zink"]);
    inOrder(names("en"), ["Calcium", "Copper", "Iodine", "Iron", "Zinc"]);
  });

  it("puts vitamin B6 before B12", () => {
    inOrder(names("de"), [
      "Vitamin A",
      "Vitamin B6",
      "Vitamin B12",
      "Vitamin C",
    ]);
  });

  it("sorts an accented letter where the language has it", () => {
    const [vitaminA] = catalog("en");
    const entry = (label: string) => ({ ...vitaminA, label });
    const sorted = (locale: string, labels: string[]) =>
      ingredientOptions(labels.map(entry), locale).map((e) => e.label);
    expect(sorted("de", ["Zink", "Öl", "Phosphor", "Natrium"])).toEqual([
      "Natrium",
      "Öl",
      "Phosphor",
      "Zink",
    ]);
    // Polish has Ż as a letter of its own, after Z.
    expect(sorted("pl", ["Żelazo", "Zioła", "Cynk"])).toEqual([
      "Cynk",
      "Zioła",
      "Żelazo",
    ]);
  });

  it("offers only what a composition may name, and nothing before the read", () => {
    expect(names("en")).not.toContain("Water");
    expect(ingredientOptions(undefined, "en")).toEqual([]);
  });
});
