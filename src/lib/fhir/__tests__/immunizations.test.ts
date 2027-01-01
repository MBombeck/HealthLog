/**
 * The vaccination record as FHIR `Immunization`: the codes, the wording, the
 * batch and the place of each dose, and what stays out.
 */
import { describe, expect, it } from "vitest";

import type { DoctorReportData } from "@/lib/doctor-report-data";
import {
  immunizationResourceId,
  isImmunizationResourceId,
  VACCINE_SLUG_SYSTEM,
  vaccinationPlace,
  vaccinationSiteOf,
  vaccineOf,
} from "@/lib/fhir/immunization-mapping";
import {
  immunizationsAsShared,
  immunizationsFromReportData,
} from "@/lib/fhir/resources";
import { codingOf, conceptCode } from "@/lib/import/fhir-bundle/fields";
import { VACCINE_CATALOG_SLUGS } from "@/lib/vaccinations/vaccine-catalog";
import { vaccinationSiteEnum } from "@/lib/validations/vaccinations";

type Dose = NonNullable<DoctorReportData["immunizations"]>[number];

const NOW = new Date("2026-12-20T09:00:00.000Z");

function dose(overrides: Partial<Dose> = {}): Dose {
  return {
    id: "dose-1",
    occurredAt: "2026-05-03T12:00:00.000Z",
    antigenSlug: "tetanus",
    vaccineName: null,
    lotNumber: null,
    lotExpiresOn: null,
    doseNumber: null,
    seriesDoses: null,
    site: null,
    practitionerName: null,
    series: [],
    ...overrides,
  };
}

const emit = (...doses: Dose[]) =>
  immunizationsFromReportData({ immunizations: doses }, NOW);

describe("immunizationsFromReportData", () => {
  it("carries a full dose field by field", () => {
    expect(
      emit(
        dose({
          vaccineName: "Booster from the card",
          lotNumber: " LOT-1 ",
          lotExpiresOn: "2027-06-30",
          doseNumber: 2,
          seriesDoses: 3,
          site: "LEFT_ARM",
          practitionerName: "Example Practice",
        }),
      ),
    ).toEqual([
      {
        resourceType: "Immunization",
        id: immunizationResourceId("dose-1"),
        status: "completed",
        vaccineCode: {
          coding: [
            { system: "http://hl7.org/fhir/sid/cvx", code: "112" },
            { system: "http://www.whocc.no/atc", code: "J07AM01" },
            {
              system: VACCINE_SLUG_SYSTEM,
              code: "tetanus",
              display: "Tetanus",
            },
          ],
          text: "Booster from the card",
        },
        patient: { reference: "Patient/patient-1" },
        occurrenceDateTime: "2026-05-03",
        primarySource: false,
        lotNumber: "LOT-1",
        expirationDate: "2027-06-30",
        site: {
          coding: [
            {
              system: "http://terminology.hl7.org/CodeSystem/v3-ActSite",
              code: "LA",
              display: "left arm",
            },
          ],
          text: "Left arm",
        },
        performer: [{ actor: { display: "Example Practice" } }],
        protocolApplied: [
          { doseNumberPositiveInt: 2, seriesDosesPositiveInt: 3 },
        ],
      },
    ]);
  });

  it("names a vaccine the catalogue does not know in text, without a code", () => {
    const [named] = emit(dose({ antigenSlug: null, vaccineName: "Old card" }));
    expect(named.vaccineCode).toEqual({ text: "Old card" });
    const [retired] = emit(dose({ antigenSlug: "no-such-slug" }));
    expect(retired.vaccineCode).toEqual({ text: "Vaccine not named" });
  });

  it("leaves out every field the dose does not have", () => {
    const [bare] = emit(dose());
    expect(Object.keys(bare).sort()).toEqual([
      "id",
      "occurrenceDateTime",
      "patient",
      "primarySource",
      "resourceType",
      "status",
      "vaccineCode",
    ]);
  });

  it("does not state a day to come as a dose given", () => {
    const at = (occurredAt: string) => emit(dose({ occurredAt })).length;
    expect(at("2026-12-20T12:00:00.000Z")).toBe(1);
    expect(at("2026-12-21T12:00:00.000Z")).toBe(0);
    expect(at("2027-03-01T12:00:00.000Z")).toBe(0);
  });
});

describe("what the import reads back", () => {
  it.each(VACCINE_CATALOG_SLUGS)("%s is the same vaccine again", (slug) => {
    for (const vaccineName of [null, "As on the card"]) {
      const [{ vaccineCode }] = emit(dose({ antigenSlug: slug, vaccineName }));
      expect(
        vaccineOf(
          codingOf(vaccineCode, VACCINE_SLUG_SYSTEM),
          vaccineCode.text ?? "",
        ),
      ).toEqual({ antigenSlug: slug, vaccineName });
    }
  });

  it.each(vaccinationSiteEnum.options)("%s is the same place again", (site) => {
    const place = vaccinationPlace(site);
    expect(
      vaccinationSiteOf(
        (element, system) => conceptCode(place[element], system),
        place.site?.text ?? null,
      ),
    ).toBe(site);
  });

  it("does not read a place out of a code it does not know", () => {
    expect(vaccinationSiteOf(() => "BN", "both nostrils")).toBeNull();
    expect(vaccinationSiteOf(() => null, null)).toBeNull();
  });

  it("gives each dose an id of its own that says nothing about the row", () => {
    const id = immunizationResourceId("dose-1");
    expect(isImmunizationResourceId(id)).toBe(true);
    expect(id).not.toContain("dose-1");
    expect(id).not.toBe(immunizationResourceId("dose-2"));
    expect(isImmunizationResourceId("immunization-1")).toBe(false);
  });
});

describe("immunizationsAsShared", () => {
  const full = dose({
    vaccineName: "Booster from the card",
    lotNumber: "LOT-1",
    lotExpiresOn: "2027-06-30",
    doseNumber: 2,
    seriesDoses: 3,
    site: "LEFT_ARM",
    practitionerName: "Example Practice",
    series: [{ antigen: "tetanus", position: 2, total: 3, booster: false }],
  });

  it("keeps what the shared page prints and drops the rest", () => {
    const [shared] = emit(...(immunizationsAsShared([full]) ?? []));
    expect(shared).toMatchObject({
      vaccineCode: { text: "Tetanus" },
      lotNumber: "LOT-1",
      expirationDate: "2027-06-30",
      protocolApplied: [
        { doseNumberPositiveInt: 2, seriesDosesPositiveInt: 3 },
      ],
    });
    expect(shared).not.toHaveProperty("site");
    expect(shared).not.toHaveProperty("performer");
    expect(JSON.stringify(shared)).not.toContain("from the card");
  });

  it("drops a dose number the page does not print", () => {
    for (const series of [
      [],
      [{ antigen: "tetanus", position: 4, total: 3, booster: true }],
    ]) {
      const [shared] = emit(
        ...(immunizationsAsShared([{ ...full, doseNumber: 4, series }]) ?? []),
      );
      expect(shared).not.toHaveProperty("protocolApplied");
    }
  });

  it("keeps the wording where it is the only name", () => {
    expect(
      immunizationsAsShared([{ ...full, antigenSlug: null }])?.[0].vaccineName,
    ).toBe("Booster from the card");
    expect(immunizationsAsShared(null)).toBeUndefined();
  });
});
