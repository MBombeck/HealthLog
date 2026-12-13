import { describe, expect, it } from "vitest";

import { labMarkersNamedIn } from "../lab-question-match";
import type { IndexedMarker, MarkerIndex } from "@/lib/labs/biomarker-resolve";

function marker(id: string, name: string, hidden = false): IndexedMarker {
  return {
    id,
    name,
    unit: "U/L",
    lowerBound: null,
    upperBound: null,
    panel: null,
    analyteKey: null,
    hidden,
    createdAt: new Date("2024-01-01T00:00:00.000Z"),
  };
}

const index: MarkerIndex = {
  markers: [
    marker("alt", "ALT (GPT)"),
    marker("ast", "AST (GOT)"),
    marker("b12", "Vitamin B12"),
    marker("d", "Vitamin D (25-OH)"),
    marker("na", "Natrium"),
    marker("old", "Ferritin", true),
  ],
  aliases: [{ biomarkerId: "na", name: "Na", nameFolded: "na" }],
};

const named = (message: string) =>
  labMarkersNamedIn(index, message).map((m) => m.id);

describe("labMarkersNamedIn", () => {
  it("finds a marker by the abbreviation before its gloss", () => {
    expect(named("What is my ALT history?")).toEqual(["alt"]);
  });

  it("finds a marker by its full name, glossed", () => {
    expect(named("What is my history for ALT (GPT)?")).toEqual(["alt"]);
  });

  it("finds a marker by the gloss and by a catalog name", () => {
    expect(named("GPT trend please")).toEqual(["alt"]);
    expect(named("how did my alanine aminotransferase change")).toEqual([
      "alt",
    ]);
  });

  it("finds 'ALT (GPT)' for an account whose marker is called 'ALT'", () => {
    const plain: MarkerIndex = { markers: [marker("alt", "ALT")], aliases: [] };
    expect(
      labMarkersNamedIn(plain, "Show ALT (GPT) over the years").map(
        (m) => m.id,
      ),
    ).toEqual(["alt"]);
  });

  it("does not read a short common word written in lower case as a marker", () => {
    expect(named("Wie alt bin ich laut meinen Daten?")).toEqual([]);
    expect(named("Is salt bad for my blood pressure?")).toEqual([]);
  });

  it("matches an alias of the account, case and folding aside", () => {
    expect(named("Mein Na war zuletzt?")).toEqual(["na"]);
    expect(named("natrium bitte")).toEqual(["na"]);
  });

  it("keeps the order the question names them in, at most three, hidden left out", () => {
    expect(
      named("Compare vitamin d, AST, ALT and vitamin B12 and my ferritin"),
    ).toEqual(["d", "ast", "alt"]);
  });
});
