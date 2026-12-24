/* eslint-disable @typescript-eslint/no-explicit-any -- FHIR JSON read back in assertions */
import { describe, expect, it } from "vitest";

import {
  VC_TYPE,
  buildHealthCardBundle,
  healthCardPayload,
  humanName,
  type HealthCardContent,
} from "../bundle";

const patient = { name: "Erika Maria Musterfrau", birthDate: "1980-04-12" };

const dose = {
  occurredAt: new Date("2025-10-01T12:00:00Z"),
  antigenSlug: "tdap",
  vaccineName: "Boostrix",
  customVaccineName: null,
  lotNumber: "AB123",
};

const ldl = {
  analyte: "LDL",
  markerName: "LDL cholesterol",
  value: 130,
  valueText: null,
  unit: "mg/dL",
  takenAt: new Date("2025-11-02T08:30:00.123Z"),
  referenceLow: null,
  referenceHigh: 116,
};

function content(over: Partial<HealthCardContent> = {}): HealthCardContent {
  return { patient, vaccinations: [dose], labResults: [ldl], ...over };
}

function walk(value: unknown, visit: (key: string, v: unknown) => void) {
  if (Array.isArray(value)) value.forEach((v) => walk(v, visit));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      visit(k, v);
      walk(v, visit);
    }
  }
}

describe("the card bundle", () => {
  it("is a collection with the patient at resource:0 and short references", () => {
    const bundle = buildHealthCardBundle(content())!;
    expect(bundle.resourceType).toBe("Bundle");
    expect(bundle.type).toBe("collection");
    const entries = bundle.entry as { fullUrl: string; resource: any }[];
    expect(entries.map((e) => e.fullUrl)).toEqual([
      "resource:0",
      "resource:1",
      "resource:2",
    ]);
    expect(entries[0].resource).toEqual({
      resourceType: "Patient",
      name: [{ family: "Musterfrau", given: ["Erika", "Maria"] }],
      birthDate: "1980-04-12",
    });
    expect(entries[1].resource.patient).toEqual({ reference: "resource:0" });
    expect(entries[2].resource.subject).toEqual({ reference: "resource:0" });
  });

  it("writes the dose with CVX, a date and its lot", () => {
    const imm = (buildHealthCardBundle(content())!.entry as any[])[1].resource;
    expect(imm).toEqual({
      resourceType: "Immunization",
      status: "completed",
      vaccineCode: {
        coding: [{ system: "http://hl7.org/fhir/sid/cvx", code: "115" }],
      },
      patient: { reference: "resource:0" },
      occurrenceDateTime: "2025-10-01",
      lotNumber: "AB123",
    });
  });

  it("names a dose without CVX by ATC plus text, and a free-text one by text", () => {
    const atc = (
      buildHealthCardBundle(
        content({
          vaccinations: [
            { ...dose, antigenSlug: "diphtheria", vaccineName: "D" },
          ],
          labResults: [],
        }),
      )!.entry as any[]
    )[1].resource.vaccineCode;
    expect(atc).toEqual({
      coding: [{ system: "http://www.whocc.no/atc", code: "J07AF01" }],
      text: "D",
    });
    const free = (
      buildHealthCardBundle(
        content({
          vaccinations: [
            { ...dose, antigenSlug: null, vaccineName: "Pocken 1975" },
          ],
          labResults: [],
        }),
      )!.entry as any[]
    )[1].resource.vaccineCode;
    expect(free).toEqual({ text: "Pocken 1975" });
  });

  it("writes a lab value with LOINC, UCUM and its range, no milliseconds", () => {
    const obs = (buildHealthCardBundle(content())!.entry as any[])[2].resource;
    expect(obs.status).toBe("final");
    expect(obs.code.coding[0].system).toBe("http://loinc.org");
    expect(obs.code.text).toBeUndefined();
    expect(obs.effectiveDateTime).toBe("2025-11-02T08:30:00Z");
    expect(obs.valueQuantity).toMatchObject({ value: 130, unit: "mg/dL" });
    expect(obs.referenceRange[0].high.value).toBe(116);
    expect(obs.referenceRange[0].low).toBeUndefined();
  });

  it("keeps the name as text when the analyte has no LOINC code", () => {
    const obs = (
      buildHealthCardBundle(
        content({
          vaccinations: [],
          labResults: [
            { ...ldl, analyte: "Zonulin", markerName: null, unit: "ng/mL" },
          ],
        }),
      )!.entry as any[]
    )[1].resource;
    expect(obs.code).toEqual({ text: "Zonulin" });
    expect(obs.valueQuantity).toEqual({ value: 130, unit: "ng/mL" });
  });

  it("writes a qualitative result as a concept and refuses an empty one", () => {
    const obs = (
      buildHealthCardBundle(
        content({
          vaccinations: [],
          labResults: [{ ...ldl, value: null, valueText: "negativ" }],
        }),
      )!.entry as any[]
    )[1].resource;
    expect(obs.valueQuantity).toBeUndefined();
    expect(obs.valueCodeableConcept).toBeDefined();
    expect(
      buildHealthCardBundle(
        content({ labResults: [{ ...ldl, value: null, valueText: "  " }] }),
      ),
    ).toBeNull();
  });

  it("carries no id, meta, narrative or display anywhere", () => {
    const bundle = buildHealthCardBundle(content())!;
    walk(bundle, (key) => {
      expect(["id", "meta", "display"]).not.toContain(key);
    });
    for (const e of bundle.entry as any[])
      expect(e.resource.text).toBeUndefined();
  });

  it("orders each kind oldest first", () => {
    const older = {
      ...dose,
      occurredAt: new Date("2020-01-01T12:00:00Z"),
      lotNumber: "OLD",
    };
    const bundle = buildHealthCardBundle(
      content({ vaccinations: [dose, older] }),
    )!;
    expect((bundle.entry as any[])[1].resource.lotNumber).toBe("OLD");
  });
});

describe("the card payload", () => {
  it("names the issuer, the issue second and the types that apply", () => {
    const c = content();
    const p = healthCardPayload(
      "https://h.example",
      new Date("2026-12-07T10:00:00.900Z"),
      c,
      buildHealthCardBundle(c)!,
    ) as any;
    expect(p.iss).toBe("https://h.example");
    expect(p.nbf).toBe(Date.parse("2026-12-07T10:00:00Z") / 1000);
    expect(p.vc.type).toEqual([
      VC_TYPE.healthCard,
      VC_TYPE.immunization,
      VC_TYPE.laboratory,
    ]);
    expect(p.vc.credentialSubject.fhirVersion).toBe("4.0.1");
    const labsOnly = content({ vaccinations: [] });
    expect(
      (
        healthCardPayload(
          "https://h.example",
          new Date(),
          labsOnly,
          buildHealthCardBundle(labsOnly)!,
        ) as any
      ).vc.type,
    ).toEqual([VC_TYPE.healthCard, VC_TYPE.laboratory]);
  });
});

describe("humanName", () => {
  it("splits on the last word", () => {
    expect(humanName("Cher")).toEqual({ family: "Cher" });
    expect(humanName("  Ada   Lovelace ")).toEqual({
      family: "Lovelace",
      given: ["Ada"],
    });
  });
});
