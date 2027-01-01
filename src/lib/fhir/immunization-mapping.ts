/**
 * One dose as an R4 `Immunization`, in one place: the FHIR export and read
 * face (`./resources/immunizations`), the SMART Health Card
 * (`@/lib/health-cards/bundle`) and the FHIR import
 * (`@/lib/import/fhir-bundle/records`) all take their codes from here, so what
 * is written is what is read back.
 */
import { createHash } from "node:crypto";

import { ATC_SYSTEM, CVX_SYSTEM, cvxForSlug } from "@/lib/health-cards/cvx";
import { ownValue } from "@/lib/own-key";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { resolveCatalogEntry } from "@/lib/vaccinations/vaccine-catalog";
import type { VaccinationSite } from "@/generated/prisma/client";

/**
 * HealthLog's own vaccine vocabulary: the catalogue slug. CVX has no code for
 * some combinations and two of them share an ATC code, so only the slug says
 * which catalogue entry a dose is.
 */
export const VACCINE_SLUG_SYSTEM =
  "https://healthlog.dev/fhir/CodeSystem/vaccine";

const ACT_SITE_SYSTEM = "http://terminology.hl7.org/CodeSystem/v3-ActSite";
const SNOMED_SYSTEM = "http://snomed.info/sct";

/** The published codes of a catalogue entry, CVX first; none for a name only. */
export function vaccineCodings(
  slug: string | null,
): Array<{ system: string; code: string }> {
  const entry = resolveCatalogEntry(slug);
  if (!entry) return [];
  const cvx = cvxForSlug(entry.slug);
  return [
    ...(cvx ? [{ system: CVX_SYSTEM, code: cvx }] : []),
    { system: ATC_SYSTEM, code: entry.atc },
  ];
}

/** What every surface states about a dose that was given. */
export function givenDose(dose: {
  occurredAt: Date;
  lotNumber: string | null;
}): { status: "completed"; occurrenceDateTime: string; lotNumber?: string } {
  const lot = dose.lotNumber?.trim();
  return {
    status: "completed",
    // A dose is a date-only value stored at a fixed hour of its UTC day.
    occurrenceDateTime: dateOnlyKey(dose.occurredAt),
    ...(lot ? { lotNumber: lot } : {}),
  };
}

interface Place {
  /** A part of the body is a `site`; by mouth or nose is a `route`. */
  element: "site" | "route";
  system?: string;
  code?: string;
  display?: string;
  text: string;
}

const PLACES: Record<VaccinationSite, Place> = {
  LEFT_ARM: {
    element: "site",
    system: ACT_SITE_SYSTEM,
    code: "LA",
    display: "left arm",
    text: "Left arm",
  },
  RIGHT_ARM: {
    element: "site",
    system: ACT_SITE_SYSTEM,
    code: "RA",
    display: "right arm",
    text: "Right arm",
  },
  LEFT_THIGH: {
    element: "site",
    system: ACT_SITE_SYSTEM,
    code: "LT",
    display: "left thigh",
    text: "Left thigh",
  },
  RIGHT_THIGH: {
    element: "site",
    system: ACT_SITE_SYSTEM,
    code: "RT",
    display: "right thigh",
    text: "Right thigh",
  },
  ORAL: {
    element: "route",
    system: SNOMED_SYSTEM,
    code: "26643006",
    display: "Oral route",
    text: "Oral",
  },
  NASAL: {
    element: "route",
    system: SNOMED_SYSTEM,
    code: "46713006",
    display: "Nasal route",
    text: "Nasal",
  },
  OTHER: { element: "site", text: "Other" },
};

interface Concept {
  coding?: Array<{ system: string; code: string; display?: string }>;
  text: string;
}

/** The stored site as `site` or `route`; empty for none. */
export function vaccinationPlace(site: string | null): {
  site?: Concept;
  route?: Concept;
} {
  const place = site ? ownValue(PLACES, site) : undefined;
  if (!place) return {};
  const { element, system, code, display, text } = place;
  return {
    [element]: {
      ...(system && code ? { coding: [{ system, code, display }] } : {}),
      text,
    },
  };
}

/**
 * The stored site an `Immunization` names, by code; `codeIn` reads the code of
 * a system out of one element. A site without a known code answers null, but
 * for the one this vocabulary writes as text.
 */
export function vaccinationSiteOf(
  codeIn: (element: "site" | "route", system: string) => string | null,
  siteText: string | null,
): VaccinationSite | null {
  for (const [site, place] of Object.entries(PLACES)) {
    if (!place.system) continue;
    if (codeIn(place.element, place.system) === place.code) {
      return site as VaccinationSite;
    }
  }
  return siteText === PLACES.OTHER.text ? "OTHER" : null;
}

/**
 * Which vaccine a `vaccineCode` names. The catalogue slug under HealthLog's own
 * system says so outright; the person's wording is then the text, unless the
 * text is the catalogue name the export filled in. Another server's file has
 * no slug and keeps the vaccine as that server names it.
 */
export function vaccineOf(
  slugCoding: { code: string; display: string | null } | null,
  name: string,
): { antigenSlug: string | null; vaccineName: string | null } {
  const entry = resolveCatalogEntry(slugCoding?.code);
  if (!entry) return { antigenSlug: null, vaccineName: name };
  return {
    antigenSlug: entry.slug,
    vaccineName: name === slugCoding?.display ? null : name,
  };
}

const RESOURCE_ID = /^immunization-[0-9a-f]{32}$/u;

/**
 * The resource id of a stored dose: the same in every export, whatever was
 * added or deleted around it, and unique across accounts, because the import
 * recognises a resource by it. A digest, so no database id leaves.
 */
export function immunizationResourceId(recordId: string): string {
  const digest = createHash("sha256")
    .update(`vaccination\u0000${recordId}`)
    .digest("hex");
  return `immunization-${digest.slice(0, 32)}`;
}

export function isImmunizationResourceId(id: string | null): id is string {
  return id !== null && RESOURCE_ID.test(id);
}
