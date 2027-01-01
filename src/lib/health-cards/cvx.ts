/**
 * Catalogue slug → CDC CVX code, for the `vaccineCode` of a SMART Health Card
 * (#1437). CVX is the vaccine vocabulary verifiers know (Apple Health among
 * them); the catalogue's own ATC code rides along only where CVX has no code.
 *
 * Every code is the CDC's "unspecified formulation" entry where one exists,
 * because that is what the CDC defines it for: a dose recorded from a
 * vaccination card, where the product is not known. Taken from the CDC CVX
 * table (`cvx.txt`, December 2026). A slug missing here has no CVX code that
 * names the same antigen combination without naming a product.
 */
import { ownValue } from "@/lib/own-key";

export const CVX_SYSTEM = "http://hl7.org/fhir/sid/cvx";
export const ATC_SYSTEM = "http://www.whocc.no/atc";

export const CVX_BY_SLUG: Readonly<Record<string, string>> = {
  tetanus: "112",
  pertussis: "11",
  polio: "89",
  "hepatitis-b": "45",
  "covid-19": "213",
  influenza: "88",
  pneumococcal: "109",
  "herpes-zoster": "188",
  rsv: "314",
  measles: "05",
  mumps: "07",
  rubella: "06",
  varicella: "21",
  hib: "17",
  rotavirus: "122",
  hpv: "137",
  tuberculosis: "19",
  fsme: "222",
  "hepatitis-a": "85",
  "meningococcal-acwy": "108",
  "meningococcal-b": "164",
  rabies: "90",
  typhoid: "91",
  "yellow-fever": "184",
  "japanese-encephalitis": "129",
  cholera: "26",
  dengue: "330",
  mpox: "325",
  td: "139",
  tdap: "115",
  "dtap-ipv": "130",
  // Not 146, whose definition names the carrier protein of one Hib conjugate.
  hexavalent: "132",
  mmr: "03",
  mmrv: "94",
  "hepa-hepb": "104",
};

/**
 * Entries whose ATC code says more than the record does. ATC has no code for
 * "a vaccine against this, type unknown" and lists one per type instead: the
 * one in the catalogue stands for the whole group there, but sent out it
 * would claim an RNA-based COVID-19 vaccine, or the inactivated polio one,
 * for a dose nobody described. These go out with their CVX code alone.
 */
const ATC_NAMES_A_TYPE: ReadonlySet<string> = new Set([
  "pertussis",
  "polio",
  "covid-19",
  "influenza",
  "pneumococcal",
  "herpes-zoster",
  "rotavirus",
  "hpv",
  "meningococcal-acwy",
  "meningococcal-b",
  "typhoid",
  "japanese-encephalitis",
  "cholera",
  "tdap",
]);

/**
 * The published codes of a catalogue vaccine, CVX first. None of them names a
 * type, a technology or a strain count the slug does not.
 */
export function publishedVaccineCodes(entry: {
  slug: string;
  atc: string;
}): Array<{ system: string; code: string }> {
  const cvx = cvxForSlug(entry.slug);
  return [
    ...(cvx ? [{ system: CVX_SYSTEM, code: cvx }] : []),
    ...(ATC_NAMES_A_TYPE.has(entry.slug)
      ? []
      : [{ system: ATC_SYSTEM, code: entry.atc }]),
  ];
}

export function cvxForSlug(slug: string | null | undefined): string | null {
  if (!slug) return null;
  return ownValue(CVX_BY_SLUG, slug) ?? null;
}
