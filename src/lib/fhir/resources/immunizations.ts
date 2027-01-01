/**
 * The vaccination record as FHIR R4: one `Immunization` per dose given.
 *
 * Reads the report payload, so the leaf, the vaccinations module and the
 * absence of the private note are decided where the PDF's are. The batch's
 * expiry date rides `expirationDate`; the doctor or practice is a display-only
 * performer, as on an imaging exam. Booster reminders and booked visits are
 * not in the payload and never become an `Immunization`.
 */
import type { DoctorReportData } from "@/lib/doctor-report-data";
import {
  givenDose,
  immunizationResourceId,
  vaccinationPlace,
  vaccineCodings,
  VACCINE_SLUG_SYSTEM,
} from "@/lib/fhir/immunization-mapping";
import { patientRef } from "@/lib/fhir/resources/common";
import type { FhirCodeableConcept, FhirImmunization } from "@/lib/fhir/types";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { resolveCatalogEntry } from "@/lib/vaccinations/vaccine-catalog";

type Dose = NonNullable<DoctorReportData["immunizations"]>[number];

/** The zone furthest ahead of UTC: a day that has begun nowhere is to come. */
const FURTHEST_AHEAD_MS = 14 * 60 * 60 * 1000;

/**
 * The published codes, the catalogue slug under HealthLog's own system, and as
 * text the person's own wording, else the catalogue's English name. A vaccine
 * the catalogue does not know is text alone.
 */
function vaccineCode(dose: Dose): FhirCodeableConcept {
  const entry = resolveCatalogEntry(dose.antigenSlug);
  if (!entry)
    return {
      text: dose.vaccineName ?? dose.antigenSlug ?? "Vaccine not named",
    };
  const display = getServerTranslator("en").t(
    `vaccinations.catalog.${entry.slug}`,
  );
  return {
    coding: [
      ...vaccineCodings(entry.slug),
      { system: VACCINE_SLUG_SYSTEM, code: entry.slug, display },
    ],
    text: dose.vaccineName ?? display,
  };
}

export function immunizationsFromReportData(
  data: Pick<DoctorReportData, "immunizations">,
  now: Date = new Date(),
): FhirImmunization[] {
  const lastDay = dateOnlyKey(new Date(now.getTime() + FURTHEST_AHEAD_MS));
  return (data.immunizations ?? []).flatMap((dose) => {
    const given = givenDose({
      occurredAt: new Date(dose.occurredAt),
      lotNumber: dose.lotNumber,
    });
    // The form refuses a day to come; a restored row may still carry one.
    if (given.occurrenceDateTime > lastDay) return [];
    return [
      {
        resourceType: "Immunization" as const,
        id: immunizationResourceId(dose.id),
        ...given,
        vaccineCode: vaccineCode(dose),
        patient: patientRef,
        // The person's own record of the dose, not the vaccinator's.
        primarySource: false,
        ...(dose.lotExpiresOn ? { expirationDate: dose.lotExpiresOn } : {}),
        ...vaccinationPlace(dose.site),
        ...(dose.practitionerName
          ? { performer: [{ actor: { display: dose.practitionerName } }] }
          : {}),
        // R4 wants a dose number on every `protocolApplied`, so a series
        // length recorded without one has no place here.
        ...(dose.doseNumber
          ? {
              protocolApplied: [
                {
                  doseNumberPositiveInt: dose.doseNumber,
                  ...(dose.seriesDoses
                    ? { seriesDosesPositiveInt: dose.seriesDoses }
                    : {}),
                },
              ],
            }
          : {}),
      },
    ];
  });
}

/**
 * The doses as the page behind a share link prints them: the catalogue's name
 * where there is one, the day, the position in the series and the batch. The
 * person's own wording for a catalogue vaccine, the arm and the practice are
 * not on that page, so its FHIR download leaves them out too.
 */
export function immunizationsAsShared(
  doses: DoctorReportData["immunizations"],
): DoctorReportData["immunizations"] {
  return doses?.map((dose) => {
    const printsPosition = dose.series.length > 0 && !dose.series[0].booster;
    return {
      ...dose,
      vaccineName: resolveCatalogEntry(dose.antigenSlug)
        ? null
        : dose.vaccineName,
      site: null,
      practitionerName: null,
      doseNumber: printsPosition ? dose.doseNumber : null,
      seriesDoses: printsPosition ? dose.seriesDoses : null,
    };
  });
}
