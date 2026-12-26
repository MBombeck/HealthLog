/**
 * Which printed names a marker remembers. A name printed without a specimen
 * says nothing about a marker that names one: "pH" learned for the urine
 * marker would file the next blood pH there. Both reviews (the lab scan and
 * the stored document) learn through `rememberImportAlias`, so the rule is
 * held here once.
 */
import { describe, expect, it, vi } from "vitest";

import { SERVER_FEATURES } from "@/lib/server-features";

import { rememberImportAlias } from "../biomarker-aliases";

/**
 * The alias written for `printed` on a marker called `markerName`, or null,
 * in an account that has markers called `others` as well.
 */
async function learned(
  markerName: string,
  printed: string,
  others: readonly string[] = [],
) {
  const upsert = vi.fn(async (_args: { create: { name: string } }) => ({}));
  const markers = [...others, markerName].map((name) => ({
    id: name === markerName ? "bm-1" : name,
    name,
    unit: "mg/dL",
    analyteKey: null,
    hidden: false,
    units: [],
  }));
  const client = {
    biomarker: { findMany: vi.fn(async () => markers) },
    biomarkerAlias: { findMany: vi.fn(async () => []), upsert },
  } as unknown as Parameters<typeof rememberImportAlias>[0];
  const written = await rememberImportAlias(
    client,
    "user-1",
    { id: "bm-1", name: markerName, analyteKey: null },
    printed,
  );
  const name = upsert.mock.calls[0]?.[0].create.name ?? null;
  expect(written).toBe(name !== null);
  return name;
}

describe("a printed name that leaves the marker's specimen out", () => {
  it.each([
    ["Urin-pH", "pH"],
    ["pH (Urin)", "pH"],
    ["pH (Urin)", "pH-Wert"],
    ["Urine pH", "pH"],
    ["Urinkreatinin", "Krea"],
    ["pH (Urin)", "pH (Blut)"],
    ["Krea/U", "Krea"],
    ["pH (Blut)", "pH"],
    ["Zink im Serum", "Zink"],
    ["Calprotectin (Stuhl)", "Calprotectin EIA"],
    ["Okkultes Blut (Stuhl)", "Okkultes Blut"],
    ["Cortisol (Speichel)", "Cortisol morgens"],
    ["Eiweiß im Liquor", "Eiweiß"],
    ["pH des urines", "pH"],
    ["pH en orina", "pH"],
    ["pH moczu", "pH"],
    ["pH мочи", "pH"],
    ["소변 pH", "pH"],
    ["尿pH", "pH"],
    ["尿酸碱度", "酸碱度"],
    ["尿蛋白", "蛋白"],
    ["Harnzucker", "Zucker"],
    ["Chlorid (Schweiß)", "Chlorid i.S."],
  ])("%s does not learn %s", async (marker, printed) => {
    expect(await learned(marker, printed)).toBeNull();
  });
});

describe("a printed name that is as good as the marker's", () => {
  it.each([
    // The report names the specimen too, in whatever words.
    ["pH (Urin)", "U-pH"],
    ["pH (Urin)", "pH i.U."],
    ["Urin-pH", "pH (urine)"],
    ["Zink (Serum)", "Zink i.S."],
    ["Zink (Plasma)", "Zink im Blut"],
    ["Okkultes Blut (Stuhl)", "Hämoccult Stuhl"],
    // The marker names none.
    ["pH", "pH-Wert"],
    ["RDW-CV", "Red cell distribution width (RDW)"],
    ["Bilirubin", "Bili ges."],
    // Words that only look like one.
    ["Harnsäure", "Urat"],
    ["White blood cells", "WBC"],
    ["Blutzucker", "Glukose nüchtern"],
    ["Purine", "Purinkörper"],
    ["Protein S", "PS-Aktivität"],
    ["Kwas moczowy", "KM"],
    ["Мочевина", "Urea-N"],
    ["尿酸", "UA"],
    ["Urinezuur", "Uraat"],
    ["G-CSF", "Filgrastim"],
    ["Quotient A u. B", "Quot. A/B"],
    ["尿素", "Harnst."],
    ["혈소판", "PLT"],
  ])("%s learns %s", async (marker, printed) => {
    expect(await learned(marker, printed)).toBe(printed);
  });
});

/**
 * A name that already arrives somewhere, or that names more than the chosen
 * marker does, was picked for one value: learned, it would send every later
 * value to that marker, in the same unit and ticked for saving.
 */
describe("a printed name that belongs to another marker", () => {
  it.each([
    ["Bilirubin direkt", "Bilirubin", ["Bilirubin gesamt"]],
    // Whatever the marker is called, the catalog sends the name elsewhere.
    ["Gallenfarbstoff", "Bilirubin", ["Bilirubin gesamt"]],
    ["Kreatinin-Clearance", "Kreatinin", ["Creatinine"]],
    // Without the other marker the name still says less than this one does.
    ["Bilirubin direkt", "Bilirubin", []],
    ["Kreatinin-Clearance", "Kreatinin", []],
    ["Lp-PLA2 Aktivität", "Lp-PLA2", []],
  ])("%s does not learn %s beside %j", async (marker, printed, others) => {
    expect(await learned(marker, printed, others)).toBeNull();
  });

  it.each([
    // The catalog knows the name, but no marker of the account answers to it.
    ["Gallenfarbstoff", "Bilirubin", ["Zink"]],
    ["RDW-CV", "Red cell distribution width (RDW)", ["Bilirubin gesamt"]],
  ])("%s learns %s beside %j", async (marker, printed, others) => {
    expect(await learned(marker, printed, others)).toBe(printed);
  });
});

it("is announced to clients that send `printedName`", () => {
  expect(SERVER_FEATURES).toContain("labs.ocr-printed-name");
});
