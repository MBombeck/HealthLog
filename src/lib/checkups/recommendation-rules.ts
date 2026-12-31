/**
 * The officially recommended check-ups, one rule per row with its source.
 *
 * Germany: the directives of the Gemeinsamer Bundesausschuss (what statutory
 * insurance offers everyone) and the STIKO standard schedule. United States:
 * USPSTF recommendations of grade A or B for the general population. Every
 * rule was read at the linked source on 2026-12-30.
 *
 * What a rule may say: ages, who it is for, how often. No risk groups, no
 * counselling, no pregnancy, nothing the record cannot decide. The two rules
 * with a longer condition (`hint`) keep it in `screeningHints`.
 *
 * Left out on purpose:
 * - Germany: the yearly pelvic exam (part of the cervical and breast
 *   appointment), the one hepatitis B and C test (part of the check-up from
 *   35), mammography from 45 to 49 (decided, not in force yet), measles for
 *   people born after 1970 (needs an unclear status nobody recorded).
 * - United States: prediabetes (only with overweight), questionnaires and
 *   counselling, vaccinations (no current CDC schedule could be confirmed).
 *
 * `id` names the check-up, not the rule: the same id carries over an age
 * border and between the countries, so a reminder made at 34 or before a
 * change of country still counts.
 */
import type { AntigenSlug } from "@/lib/vaccinations/vaccine-catalog";

export const RECOMMENDATION_IDS = [
  "check_up",
  "skin_cancer",
  "bowel_cancer",
  "cervical_cancer",
  "breast_exam",
  "mammography",
  "prostate_cancer",
  "aaa_ultrasound",
  "lung_ldct",
  "dental",
  "chlamydia",
  "chlamydia_gonorrhea",
  "blood_pressure",
  "hepatitis_c",
  "hiv",
  "osteoporosis",
  "td_vaccine",
  "influenza_vaccine",
  "pneumococcal_vaccine",
  "zoster_vaccine",
  "rsv_vaccine",
  "covid_vaccine",
] as const;
export type RecommendationId = (typeof RECOMMENDATION_IDS)[number];

export const RECOMMENDATION_COUNTRIES = ["DE", "US"] as const;
export type RecommendationCountry = (typeof RECOMMENDATION_COUNTRIES)[number];

export const RECOMMENDATION_METHODS = [
  "stool_test",
  "colonoscopy",
  "pap",
  "pap_hpv",
  "hpv",
] as const;
export type RecommendationMethod = (typeof RECOMMENDATION_METHODS)[number];

/** One way to follow a recommendation, repeated every so many months. */
export interface RecommendationInterval {
  method: RecommendationMethod | null;
  everyMonths: number;
  /** Set when the source gives a span ("every 3 to 5 years"). */
  upToMonths: number | null;
}

/**
 * How often. `interval` lists the equal alternatives, the first of which
 * prefills a reminder; `once` is one appointment, or `doses` of a vaccine;
 * `open` says the source names no interval.
 */
export type RecommendationCadence =
  | { kind: "interval"; options: readonly RecommendationInterval[] }
  | { kind: "once"; doses: number | null }
  | { kind: "open" };

export interface RecommendationRule {
  id: RecommendationId;
  country: RecommendationCountry;
  /** `FEMALE` and `MALE` are the profile's values; null applies to everyone. */
  sex: "FEMALE" | "MALE" | null;
  /** Examines an organ, so it is also listed for the profile sex `OTHER`. */
  organ: boolean;
  /** Both borders in whole years and inclusive; null where there is none. */
  minAge: number | null;
  maxAge: number | null;
  cadence: RecommendationCadence;
  /** The part of the rule the record cannot decide, shown with it. */
  condition: "sexually_active" | null;
  source: { label: string; url: string };
  /** Decided by `screeningHints`, which also reads the smoking answers. */
  hint: boolean;
  /** Decided by the vaccination log: every antigen has to hold. */
  antigens: readonly AntigenSlug[] | null;
}

const every = (
  everyMonths: number,
  method: RecommendationMethod | null = null,
  upToMonths: number | null = null,
): RecommendationInterval => ({ method, everyMonths, upToMonths });

const interval = (
  ...options: RecommendationInterval[]
): RecommendationCadence => ({ kind: "interval", options });

const ONCE: RecommendationCadence = { kind: "once", doses: null };
const OPEN: RecommendationCadence = { kind: "open" };

const EVERYONE = {
  sex: null,
  organ: false,
  minAge: null,
  maxAge: null,
  condition: null,
  hint: false,
  antigens: null,
} as const;
const FEMALE_ORGAN = { ...EVERYONE, sex: "FEMALE", organ: true } as const;
const MALE_ORGAN = { ...EVERYONE, sex: "MALE", organ: true } as const;

const gba = (path: string) => ({
  label: "G-BA",
  url: `https://www.g-ba.de/themen/methodenbewertung/erwachsene/${path}/`,
});
/** The portal of the Federal Ministry of Health, named by its publisher. */
const gesund = (path: string) => ({
  label: "BMG",
  url: `https://gesund.bund.de/${path}`,
});
const STIKO = {
  label: "STIKO",
  url: "https://www.rki.de/DE/Themen/Infektionskrankheiten/Impfen/Impfkalender/impfkalender-node.html",
};
const uspstf = (slug: string) => ({
  label: "USPSTF",
  url: `https://uspstf.ahrq.gov/uspstf/recommendation/${slug}`,
});

const GERMANY: readonly Omit<RecommendationRule, "country">[] = [
  // Gesundheitsuntersuchungs-Richtlinie: once from 18 to 34, then every
  // three years.
  {
    ...EVERYONE,
    id: "check_up",
    minAge: 18,
    maxAge: 34,
    cadence: ONCE,
    source: gba("gesundheitsuntersuchungen"),
  },
  {
    ...EVERYONE,
    id: "check_up",
    minAge: 35,
    cadence: interval(every(36)),
    source: gba("gesundheitsuntersuchungen"),
  },
  // Krebsfrüherkennungs-Richtlinie, "jedes zweite Jahr".
  {
    ...EVERYONE,
    id: "skin_cancer",
    minAge: 35,
    cadence: interval(every(24)),
    source: gesund("krebsfrueherkennung"),
  },
  // oKFE-Richtlinie, the same for both sexes since April 2025: a stool test
  // every two years, or two colonoscopies ten years apart.
  {
    ...EVERYONE,
    id: "bowel_cancer",
    minAge: 50,
    cadence: interval(every(24, "stool_test"), every(120, "colonoscopy")),
    source: gba("krebsfrueherkennung/darmkrebs-screening"),
  },
  // oKFE-Richtlinie: a smear every year, from 35 smear and HPV test together.
  {
    ...FEMALE_ORGAN,
    id: "cervical_cancer",
    minAge: 20,
    maxAge: 34,
    cadence: interval(every(12, "pap")),
    source: gba("krebsfrueherkennung/gebaermutterhalskrebs-screening"),
  },
  {
    ...FEMALE_ORGAN,
    id: "cervical_cancer",
    minAge: 35,
    cadence: interval(every(36, "pap_hpv")),
    source: gba("krebsfrueherkennung/gebaermutterhalskrebs-screening"),
  },
  // Krebsfrüherkennungs-Richtlinie: the palpation from 30.
  {
    ...FEMALE_ORGAN,
    id: "breast_exam",
    minAge: 30,
    cadence: interval(every(12)),
    source: gesund("krebsfrueherkennung"),
  },
  {
    ...FEMALE_ORGAN,
    id: "mammography",
    minAge: 50,
    maxAge: 75,
    cadence: interval(every(24)),
    source: gba("krebsfrueherkennung/mammographie-screening"),
  },
  {
    ...MALE_ORGAN,
    id: "prostate_cancer",
    minAge: 45,
    cadence: interval(every(12)),
    source: gesund("krebsfrueherkennung"),
  },
  // Gesundheitsuntersuchungs-Richtlinie, part II: men, once.
  {
    ...EVERYONE,
    id: "aaa_ultrasound",
    sex: "MALE",
    minAge: 65,
    cadence: ONCE,
    source: gba("gesundheitsuntersuchungen"),
    hint: true,
  },
  {
    ...EVERYONE,
    id: "lung_ldct",
    minAge: 50,
    maxAge: 75,
    cadence: interval(every(12)),
    source: gba("krebsfrueherkennung/lungenkrebs-screening"),
    hint: true,
  },
  {
    ...EVERYONE,
    id: "dental",
    cadence: interval(every(6)),
    source: gesund("zahnvorsorge-mundhygiene"),
  },
  // Women until they turn 25, once a year; the source sets no condition.
  {
    ...EVERYONE,
    id: "chlamydia",
    sex: "FEMALE",
    maxAge: 24,
    cadence: interval(every(12)),
    source: gesund("chlamydien"),
  },
  // STIKO standard schedule for adults, Epidemiologisches Bulletin 4/2026;
  // COVID-19 from 75 since Epidemiologisches Bulletin 28/2026.
  {
    ...EVERYONE,
    id: "td_vaccine",
    minAge: 18,
    cadence: interval(every(120)),
    source: STIKO,
    antigens: ["tetanus", "diphtheria"],
  },
  {
    ...EVERYONE,
    id: "influenza_vaccine",
    minAge: 60,
    cadence: interval(every(12)),
    source: STIKO,
    antigens: ["influenza"],
  },
  {
    ...EVERYONE,
    id: "pneumococcal_vaccine",
    minAge: 60,
    cadence: { kind: "once", doses: 1 },
    source: STIKO,
    antigens: ["pneumococcal"],
  },
  {
    ...EVERYONE,
    id: "zoster_vaccine",
    minAge: 60,
    cadence: { kind: "once", doses: 2 },
    source: STIKO,
    antigens: ["herpes-zoster"],
  },
  {
    ...EVERYONE,
    id: "rsv_vaccine",
    minAge: 75,
    cadence: { kind: "once", doses: 1 },
    source: STIKO,
    antigens: ["rsv"],
  },
  {
    ...EVERYONE,
    id: "covid_vaccine",
    minAge: 75,
    cadence: interval(every(12)),
    source: STIKO,
    antigens: ["covid-19"],
  },
];

const UNITED_STATES: readonly Omit<RecommendationRule, "country">[] = [
  // 2021: every 3 to 5 years from 18 to 39, every year from 40.
  {
    ...EVERYONE,
    id: "blood_pressure",
    minAge: 18,
    maxAge: 39,
    cadence: interval(every(36, null, 60)),
    source: uspstf("hypertension-in-adults-screening"),
  },
  {
    ...EVERYONE,
    id: "blood_pressure",
    minAge: 40,
    cadence: interval(every(12)),
    source: uspstf("hypertension-in-adults-screening"),
  },
  // 2021: a FIT every year or a colonoscopy every ten years, among others.
  {
    ...EVERYONE,
    id: "bowel_cancer",
    minAge: 45,
    maxAge: 75,
    cadence: interval(every(12, "stool_test"), every(120, "colonoscopy")),
    source: uspstf("colorectal-cancer-screening"),
  },
  // 2018: a smear every 3 years, from 30 also an HPV test every 5 years.
  {
    ...FEMALE_ORGAN,
    id: "cervical_cancer",
    minAge: 21,
    maxAge: 29,
    cadence: interval(every(36, "pap")),
    source: uspstf("cervical-cancer-screening"),
  },
  {
    ...FEMALE_ORGAN,
    id: "cervical_cancer",
    minAge: 30,
    maxAge: 65,
    cadence: interval(every(36, "pap"), every(60, "hpv")),
    source: uspstf("cervical-cancer-screening"),
  },
  // 2024.
  {
    ...FEMALE_ORGAN,
    id: "mammography",
    minAge: 40,
    maxAge: 74,
    cadence: interval(every(24)),
    source: uspstf("breast-cancer-screening"),
  },
  // 2019: men who have ever smoked, once.
  {
    ...EVERYONE,
    id: "aaa_ultrasound",
    sex: "MALE",
    minAge: 65,
    maxAge: 75,
    cadence: ONCE,
    source: uspstf("abdominal-aortic-aneurysm-screening"),
    hint: true,
  },
  // 2021.
  {
    ...EVERYONE,
    id: "lung_ldct",
    minAge: 50,
    maxAge: 80,
    cadence: interval(every(12)),
    source: uspstf("lung-cancer-screening"),
    hint: true,
  },
  // 2025, no interval established.
  {
    ...EVERYONE,
    id: "osteoporosis",
    sex: "FEMALE",
    minAge: 65,
    cadence: OPEN,
    source: uspstf("osteoporosis-screening"),
  },
  // 2020.
  {
    ...EVERYONE,
    id: "hepatitis_c",
    minAge: 18,
    maxAge: 79,
    cadence: ONCE,
    source: uspstf("hepatitis-c-screening"),
  },
  // 2019, no interval established.
  {
    ...EVERYONE,
    id: "hiv",
    minAge: 15,
    maxAge: 65,
    cadence: OPEN,
    source: uspstf("human-immunodeficiency-virus-hiv-infection-screening"),
  },
  // 2021, no interval established.
  {
    ...EVERYONE,
    id: "chlamydia_gonorrhea",
    sex: "FEMALE",
    maxAge: 24,
    cadence: OPEN,
    condition: "sexually_active",
    source: uspstf("chlamydia-and-gonorrhea-screening"),
  },
];

export const RECOMMENDATION_RULES: readonly RecommendationRule[] = [
  ...GERMANY.map((rule) => ({ ...rule, country: "DE" as const })),
  ...UNITED_STATES.map((rule) => ({ ...rule, country: "US" as const })),
];

/** The antigen a reminder made from this recommendation is cleared by. */
export function recommendationAntigen(
  id: RecommendationId | null | undefined,
): AntigenSlug | null {
  if (!id) return null;
  const rule = RECOMMENDATION_RULES.find((entry) => entry.id === id);
  return rule?.antigens?.[0] ?? null;
}
