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
    units: [],
    createdAt: new Date("2024-01-01T00:00:00.000Z"),
    unitChangedAt: null,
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

  it("matches an alias of the account as written, folding aside", () => {
    expect(named("Mein Na war zuletzt?")).toEqual(["na"]);
    expect(named("Mein NA war zuletzt?")).toEqual(["na"]);
    expect(named("natrium bitte")).toEqual(["na"]);
  });

  it("does not read a model name with a number hyphened on as a marker", () => {
    expect(named("Did GPT-4 get my labs right?")).toEqual([]);
    expect(named("GPT 4 Wochen nach der Kur?")).toEqual(["alt"]);
    expect(named("ALT-Wert bitte")).toEqual(["alt"]);
  });

  it("reads a short catalog name only in capitals", () => {
    expect(named("Alt werden ist nicht leicht")).toEqual([]);
    expect(named("Gpt trend please")).toEqual([]);
  });

  it("keeps the order the question names them in, at most three, hidden left out", () => {
    expect(
      named("Compare vitamin d, AST, ALT and vitamin B12 and my ferritin"),
    ).toEqual(["d", "ast", "alt"]);
  });

  it("does not read a neutral qualifier in parentheses as a name of its own", () => {
    const glossed: MarkerIndex = {
      markers: [
        marker("bili", "Bilirubin (Total)"),
        marker("prot", "Protein (gesamt)"),
        marker("ca", "Calcium (Serum)"),
        marker("chol", "Cholesterol (Total)"),
      ],
      aliases: [],
    };
    const ids = (message: string) =>
      labMarkersNamedIn(glossed, message).map((m) => m.id);
    expect(ids("What is my total cholesterol?")).toEqual(["chol"]);
    expect(ids("Wie ist mein Gesamtwert im Serum?")).toEqual([]);
    expect(ids("Show my bilirubin")).toEqual(["bili"]);
    expect(ids("Calcium over the years")).toEqual(["ca"]);
  });

  it("does not read a qualifier that names something else as the marker", () => {
    const ionised: MarkerIndex = {
      markers: [marker("ica", "Calcium (ionisiert)")],
      aliases: [],
    };
    expect(
      labMarkersNamedIn(ionised, "my calcium please").map((m) => m.id),
    ).toEqual([]);
    expect(
      labMarkersNamedIn(ionised, "my calcium ionisiert please").map(
        (m) => m.id,
      ),
    ).toEqual(["ica"]);
  });

  it("keeps ALT and ALP apart", () => {
    const liver: MarkerIndex = {
      markers: [marker("alt", "ALT (GPT)"), marker("alp", "ALP")],
      aliases: [],
    };
    const ids = (message: string) =>
      labMarkersNamedIn(liver, message).map((m) => m.id);
    expect(ids("What is my ALT?")).toEqual(["alt"]);
    expect(ids("What is my ALP?")).toEqual(["alp"]);
    expect(ids("How is my alkaline phosphatase?")).toEqual(["alp"]);
    expect(ids("Wie ist meine AP?")).toEqual(["alp"]);
  });

  it("does not read 'cholesterol' inside 'HDL cholesterol' as total cholesterol", () => {
    const lipids: MarkerIndex = {
      markers: [
        marker("chol", "Cholesterol (Total)"),
        marker("hdl", "HDL"),
        marker("ldl", "LDL-C"),
      ],
      aliases: [],
    };
    const ids = (message: string) =>
      labMarkersNamedIn(lipids, message).map((m) => m.id);
    expect(ids("What is my HDL cholesterol?")).toEqual(["hdl"]);
    expect(ids("Compare my LDL cholesterol and HDL")).toEqual(["ldl", "hdl"]);
    expect(ids("And my cholesterol?")).toEqual(["chol"]);
  });

  it("refuses a name two markers answer to alike instead of guessing", () => {
    const twice: MarkerIndex = {
      markers: [marker("a", "Ferritin"), marker("b", "Ferritin (Serum)")],
      aliases: [],
    };
    expect(
      labMarkersNamedIn(twice, "my ferritin please").map((m) => m.id),
    ).toEqual([]);
    expect(
      labMarkersNamedIn(twice, "my ferritin serum please").map((m) => m.id),
    ).toEqual(["b"]);
  });
});
