/**
 * Which other markers a printed name may mean. German, Dutch, Chinese and
 * Korean names carry the specimen inside the word, so "Urinkreatinin" is to
 * "Kreatinin" what "pH (urine)" is to "pH".
 */
import { describe, expect, it } from "vitest";

import { qualifiedNamesakes, type IndexedMarker } from "../marker-name-match";

function namesakes(printed: string, other: string): string[] {
  const markers = [printed, other].map((name) => ({
    id: name,
    name,
    hidden: false,
  })) as unknown as IndexedMarker[];
  return qualifiedNamesakes({ markers, aliases: [] }, printed, printed).map(
    (marker) => marker.name,
  );
}

describe("qualifiedNamesakes", () => {
  it.each([
    ["Kreatinin", "Kreatinin (Urin)"],
    ["pH", "Urin-pH"],
    ["Kreatinin", "Urinkreatinin"],
    ["Kreatinin", "Harnkreatinin"],
    ["Glukose", "Uringlukose"],
    ["Glukose nüchtern", "Uringlukose nüchtern"],
    ["Calprotectin", "Stuhlcalprotectin"],
    ["Eiweiß", "Liquoreiweiß"],
    ["Creatinine", "Urinecreatinine"],
    ["蛋白", "尿蛋白"],
    ["蛋白", "尿蛋白定量"],
    ["pH", "소변pH"],
  ])("%s may mean %s", (printed, other) => {
    expect(namesakes(printed, other)).toEqual([other]);
  });

  it.each([
    // The letters stand in the word, the name does not.
    ["pH", "Phosphat (Urin)"],
    ["K", "Urinkreatinin"],
    // Another analyte that states no specimen.
    ["Albumin", "Präalbumin"],
    ["Protein", "Lipoprotein"],
    ["Säure", "Harnsäure"],
    // The printed name says which one it is.
    ["Urinkreatinin", "Kreatinin"],
  ])("%s does not mean %s", (printed, other) => {
    expect(namesakes(printed, other)).toEqual([]);
  });
});
