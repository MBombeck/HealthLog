/**
 * Which recommended check-ups apply to one record. Pure: the caller
 * (`recommendations-read.ts`) loads the record, this decides.
 *
 * It repeats the official rule with its source and says nothing about the
 * person: no score, no "due", no judgement. A rule the record cannot decide
 * (no smoking answers for the lung CT, say) is simply not listed.
 */
import {
  RECOMMENDATION_RULES,
  type RecommendationCadence,
  type RecommendationCountry,
  type RecommendationId,
  type RecommendationRule,
} from "@/lib/checkups/recommendation-rules";
import {
  screeningHints,
  screeningRegion,
  type ScreeningInputs,
} from "@/lib/profile/life-derived";
import type { RecommendationCountryChoice } from "@/lib/settings/module-list-layout";
import type { AntigenSlug } from "@/lib/vaccinations/vaccine-catalog";

/** The recommendations are for adults; children have a schedule of their own. */
const ADULT_AGE = 18;

const DAYS_PER_YEAR = 365;
/** "Every six months" as the reminder form's own preset. */
const HALF_YEAR_DAYS = 180;

/** What the vaccination log says about one antigen. */
export interface AntigenDoses {
  /** The highest series position reached. */
  position: number;
  latestAt: Date;
}

/** The live reminders that can stand for a recommendation. */
export interface RecommendationReminder {
  label: string;
  recommendationId: string | null;
  vaccinationAntigen: string | null;
  intervalDays: number | null;
  rrule: string | null;
  lastSatisfiedAt: Date | null;
}

export interface RecommendationInput {
  /** The stored choice; null follows the account language. */
  choice: RecommendationCountryChoice | null;
  screening: ScreeningInputs;
  reminders: readonly RecommendationReminder[];
  /** Ids the person put away. */
  hidden: readonly string[];
  /** The name each one goes by in the account's language. */
  nameOf: (rule: RecommendationRule) => string;
  /** Null when the vaccination log is off or not open to the caller. */
  doses: ReadonlyMap<AntigenSlug, AntigenDoses> | null;
}

export interface CheckupRecommendation {
  id: RecommendationId;
  minAge: number | null;
  maxAge: number | null;
  condition: "sexually_active" | null;
  cadence: RecommendationCadence;
  /** The rolling interval a reminder starts with; null plans it once. */
  intervalDays: number | null;
  source: { label: string; url: string };
}

export interface CheckupRecommendations {
  /** The country in force, the account's default resolved. */
  country: RecommendationCountryChoice;
  /** What the profile lacks; the list stays empty until it is there. */
  missing: Array<"birthDate" | "sex">;
  items: CheckupRecommendation[];
  /** The ones that apply and were put away. */
  hidden: CheckupRecommendation[];
}

/**
 * The country an account starts with. German and English accounts follow
 * `screeningRegion`; any other language starts without a country rather than
 * with another country's rules.
 */
export function defaultRecommendationCountry(
  locale: string | null | undefined,
): RecommendationCountryChoice {
  return locale === "de" || locale === "en" ? screeningRegion(locale) : "off";
}

/** The rolling interval a reminder made from the recommendation starts with. */
export function recommendationIntervalDays(
  cadence: RecommendationCadence,
): number | null {
  if (cadence.kind !== "interval") return null;
  const months = cadence.options[0].everyMonths;
  return months === 6 ? HALF_YEAR_DAYS : (months / 12) * DAYS_PER_YEAR;
}

function appliesTo(rule: RecommendationRule, sex: string, age: number) {
  if (rule.minAge !== null && age < rule.minAge) return false;
  if (rule.maxAge !== null && age > rule.maxAge) return false;
  if (rule.sex === null || rule.sex === sex) return true;
  return sex === "OTHER" && rule.organ;
}

/** Whether the log answers the rule: every antigen holds. */
function dosesHold(
  rule: RecommendationRule,
  doses: ReadonlyMap<AntigenSlug, AntigenDoses>,
  now: Date,
): boolean {
  const { cadence } = rule;
  return (rule.antigens ?? []).every((antigen) => {
    const logged = doses.get(antigen);
    if (!logged) return false;
    if (cadence.kind !== "interval") {
      return (
        logged.position >= (cadence.kind === "once" ? (cadence.doses ?? 1) : 1)
      );
    }
    const until = new Date(logged.latestAt);
    until.setUTCMonth(until.getUTCMonth() + cadence.options[0].everyMonths);
    return until > now;
  });
}

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Whether a live reminder already stands for the rule: made from it, or typed
 * by hand under exactly its name. A one-time reminder
 * that is done stands for a one-time rule only: the check-up once before 35
 * does not cover the one every three years after it. For a vaccine of several
 * doses it stands until the log shows a series begun and not finished.
 */
function hasReminder(
  rule: RecommendationRule,
  { reminders, doses, nameOf }: RecommendationInput,
): boolean {
  const seriesOpen =
    rule.antigens?.some((antigen) => doses?.has(antigen)) ?? false;
  const name = nameOf(rule);
  return reminders.some((reminder) => {
    const stands =
      reminder.recommendationId === rule.id ||
      sameName(reminder.label, name) ||
      (rule.antigens as readonly string[] | null)?.includes(
        reminder.vaccinationAntigen ?? "",
      );
    if (!stands) return false;
    const doneForGood =
      reminder.intervalDays === null &&
      reminder.rrule === null &&
      reminder.lastSatisfiedAt !== null;
    return !doneForGood || (rule.cadence.kind !== "interval" && !seriesOpen);
  });
}

export function resolveCheckupRecommendations(
  input: RecommendationInput,
): CheckupRecommendations {
  const { screening } = input;
  const country =
    input.choice ?? defaultRecommendationCountry(screening.locale);
  // An account whose language has no country of its own keeps the two hints it
  // was shown before there was a choice, under the rules it saw them with.
  const hintsOnly = input.choice === null && country === "off";
  const rulesOf: RecommendationCountry | null =
    country !== "off"
      ? country
      : hintsOnly
        ? screeningRegion(screening.locale)
        : null;
  const empty = { country, missing: [], items: [], hidden: [] };
  if (rulesOf === null) return empty;

  const { ageYears, sex } = screening;
  if (ageYears === null || sex === null) {
    if (hintsOnly) return empty;
    return {
      ...empty,
      missing: [
        ...(ageYears === null ? (["birthDate"] as const) : []),
        ...(sex === null ? (["sex"] as const) : []),
      ],
    };
  }
  if (ageYears < ADULT_AGE) return empty;

  const suggested = new Set<string>(
    screeningHints(screening, rulesOf)
      .filter((hint) => hint.status === "suggested")
      .map((hint) => hint.id),
  );
  const applying = RECOMMENDATION_RULES.filter((rule) => {
    if (rule.country !== rulesOf) return false;
    if (rule.hint) return suggested.has(rule.id) && !hasReminder(rule, input);
    if (hintsOnly || !appliesTo(rule, sex, ageYears)) return false;
    if (rule.antigens !== null) {
      if (input.doses === null) return false;
      if (dosesHold(rule, input.doses, screening.now)) return false;
    }
    return !hasReminder(rule, input);
  }).map((rule): CheckupRecommendation => ({
    id: rule.id,
    minAge: rule.minAge,
    maxAge: rule.maxAge,
    condition: rule.condition,
    cadence: rule.cadence,
    intervalDays: recommendationIntervalDays(rule.cadence),
    source: rule.source,
  }));
  const putAway = new Set(input.hidden);
  return {
    country,
    missing: [],
    items: applying.filter((item) => !putAway.has(item.id)),
    hidden: applying.filter((item) => putAway.has(item.id)),
  };
}
