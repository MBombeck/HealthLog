/**
 * The FHIR R4 bundle inside a SMART Health Card (#1437).
 *
 * `Bundle.type` is `collection`; the person is `resource:0` and every other
 * entry points at it by that short URI. The card is meant to fit a QR code, so
 * the bundle follows the specification's minimisation for QR cards: no
 * `Resource.id`, no `meta`, no narrative `text`, no `Coding.display`, and no
 * `CodeableConcept.text` wherever a code says what the concept is. Where no
 * code exists (a vaccine written down by name only, an analyte the LOINC map
 * does not know, a result word with no SNOMED concept) the text stays: a
 * concept with neither would state that something was recorded and withhold
 * what.
 *
 * Pure: the route loads the rows, this shapes them.
 */
import { LOINC_SYSTEM, UCUM_SYSTEM } from "@/lib/fhir/loinc-map";
import { resolveLabCoding } from "@/lib/fhir/lab-loinc";
import { qualitativeValueConcept } from "@/lib/fhir/lab-qualitative";
import {
  DIMENSIONLESS_UNIT,
  isDimensionlessUnit,
} from "@/lib/labs/dimensionless";
import { resolveCatalogEntry } from "@/lib/vaccinations/vaccine-catalog";
import { dateOnlyKey } from "@/lib/tz/date-only";

import { ATC_SYSTEM, CVX_SYSTEM, cvxForSlug } from "./cvx";

export const FHIR_VERSION = "4.0.1";

export const VC_TYPE = {
  healthCard: "https://smarthealth.cards#health-card",
  immunization: "https://smarthealth.cards#immunization",
  laboratory: "https://smarthealth.cards#laboratory",
} as const;

const OBSERVATION_CATEGORY_SYSTEM =
  "http://terminology.hl7.org/CodeSystem/observation-category";

export interface CardPatient {
  /** The record's name as the person wrote it (`fullName`, else display name). */
  name: string;
  /** `YYYY-MM-DD`, or null when the profile has none. */
  birthDate: string | null;
}

export interface CardVaccination {
  occurredAt: Date;
  antigenSlug: string | null;
  vaccineName: string | null;
  customVaccineName: string | null;
  lotNumber: string | null;
}

export interface CardLabResult {
  analyte: string;
  /** The catalog marker's name when the reading is linked to one. */
  markerName: string | null;
  value: number | null;
  valueText: string | null;
  unit: string;
  takenAt: Date;
  referenceLow: number | null;
  referenceHigh: number | null;
}

type Json = Record<string, unknown>;

/**
 * A free-text name as a FHIR HumanName: the last word is the family name, the
 * words before it the given names. A single word is a family name alone.
 */
export function humanName(name: string): { family: string; given?: string[] } {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const family = words.pop() ?? "";
  return words.length > 0 ? { family, given: words } : { family };
}

function patientResource(patient: CardPatient): Json {
  return {
    resourceType: "Patient",
    name: [humanName(patient.name)],
    ...(patient.birthDate ? { birthDate: patient.birthDate } : {}),
  };
}

/** An instant without milliseconds; every character counts in a QR code. */
function instant(value: Date): string {
  return value.toISOString().replace(/\.\d{3}Z$/, "Z");
}

function vaccineCode(v: CardVaccination): Json {
  const cvx = cvxForSlug(v.antigenSlug);
  if (cvx) return { coding: [{ system: CVX_SYSTEM, code: cvx }] };
  const entry = resolveCatalogEntry(v.antigenSlug);
  const text = v.customVaccineName ?? v.vaccineName ?? v.antigenSlug ?? "";
  if (entry) {
    // No CVX code for this combination: the ATC code identifies it, and the
    // text names it for a reader that does not resolve ATC.
    return {
      coding: [{ system: ATC_SYSTEM, code: entry.atc }],
      ...(text ? { text } : {}),
    };
  }
  return { text };
}

function immunizationResource(v: CardVaccination): Json {
  const lot = v.lotNumber?.trim();
  return {
    resourceType: "Immunization",
    status: "completed",
    vaccineCode: vaccineCode(v),
    patient: { reference: "resource:0" },
    // A dose is a date-only value stored at a fixed hour of its UTC day.
    occurrenceDateTime: dateOnlyKey(v.occurredAt),
    // The batch expiry stays off the card: the data-minimised Immunization
    // profile a health card follows has no room for `expirationDate`.
    ...(lot ? { lotNumber: lot } : {}),
  };
}

/** Drop `display` from every coding and `text` when a coding is present. */
function minimiseConcept(concept: {
  coding?: { system?: string; code?: string; display?: string }[];
  text?: string;
}): Json {
  const coding = (concept.coding ?? []).map((c) => ({
    system: c.system,
    code: c.code,
  }));
  if (coding.length > 0) return { coding };
  return concept.text ? { text: concept.text } : {};
}

function observationResource(lab: CardLabResult): Json | null {
  const name = lab.markerName ?? lab.analyte;
  const coding = resolveLabCoding(lab.analyte, lab.unit, lab.markerName);
  const code = coding
    ? { coding: [{ system: LOINC_SYSTEM, code: coding.loinc }] }
    : { text: name };
  const base: Json = {
    resourceType: "Observation",
    status: "final",
    category: [
      {
        coding: [{ system: OBSERVATION_CATEGORY_SYSTEM, code: "laboratory" }],
      },
    ],
    code,
    subject: { reference: "resource:0" },
    effectiveDateTime: instant(lab.takenAt),
  };

  if (lab.value === null) {
    const text = lab.valueText?.trim() ?? "";
    // A row with neither a number nor a word states nothing; the route refuses
    // to issue it rather than sign an empty result.
    if (text === "") return null;
    return {
      ...base,
      valueCodeableConcept: minimiseConcept(qualitativeValueConcept(text)),
    };
  }

  const ucum = isDimensionlessUnit(lab.unit)
    ? DIMENSIONLESS_UNIT
    : (coding?.ucum ?? null);
  const quantity = (value: number): Json => ({
    value,
    ...(lab.unit ? { unit: lab.unit } : {}),
    ...(ucum ? { system: UCUM_SYSTEM, code: ucum } : {}),
  });
  const hasRange = lab.referenceLow !== null || lab.referenceHigh !== null;
  return {
    ...base,
    valueQuantity: quantity(lab.value),
    ...(hasRange
      ? {
          referenceRange: [
            {
              ...(lab.referenceLow !== null
                ? { low: quantity(lab.referenceLow) }
                : {}),
              ...(lab.referenceHigh !== null
                ? { high: quantity(lab.referenceHigh) }
                : {}),
            },
          ],
        }
      : {}),
  };
}

export interface HealthCardContent {
  patient: CardPatient;
  vaccinations: readonly CardVaccination[];
  labResults: readonly CardLabResult[];
}

/**
 * The bundle, or null when a selected lab result states nothing (no number
 * and no word). Vaccinations first, oldest first within each kind.
 */
export function buildHealthCardBundle(content: HealthCardContent): Json | null {
  const resources: Json[] = [patientResource(content.patient)];
  const doses = [...content.vaccinations].sort(
    (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime(),
  );
  for (const v of doses) resources.push(immunizationResource(v));
  const labs = [...content.labResults].sort(
    (a, b) => a.takenAt.getTime() - b.takenAt.getTime(),
  );
  for (const lab of labs) {
    const observation = observationResource(lab);
    if (!observation) return null;
    resources.push(observation);
  }
  return {
    resourceType: "Bundle",
    type: "collection",
    entry: resources.map((resource, i) => ({
      fullUrl: `resource:${i}`,
      resource,
    })),
  };
}

/** The JWS payload: issuer, issue time, credential types, the bundle. */
export function healthCardPayload(
  iss: string,
  issuedAt: Date,
  content: HealthCardContent,
  bundle: Json,
): Json {
  const type: string[] = [VC_TYPE.healthCard];
  if (content.vaccinations.length > 0) type.push(VC_TYPE.immunization);
  if (content.labResults.length > 0) type.push(VC_TYPE.laboratory);
  return {
    iss,
    nbf: Math.floor(issuedAt.getTime() / 1000),
    vc: {
      type,
      credentialSubject: { fhirVersion: FHIR_VERSION, fhirBundle: bundle },
    },
  };
}
