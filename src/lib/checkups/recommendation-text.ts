/**
 * A recommendation in words, from the structured cadence and ages the server
 * publishes: "Every 2 years, from 35". A row on a phone holds one short line,
 * so every name and line has a width to keep in every language
 * (`recommended-checkups-width.browser.test.tsx`).
 */
import type { CheckupRecommendation } from "@/lib/checkups/recommendations";
import { capitalise } from "@/lib/i18n/capitalise";
import type { Locale } from "@/lib/i18n/config";

type Translator = (
  key: string,
  params?: Record<string, string | number>,
) => string;

const KEY = "checkups.recommendations";

/** Null when the source names no interval. */
function cadenceText(
  { cadence }: CheckupRecommendation,
  t: Translator,
): string | null {
  if (cadence.kind === "open") return null;
  if (cadence.kind === "once") {
    return cadence.doses === null
      ? t(`${KEY}.cadence.once`)
      : t(`${KEY}.cadence.doses`, { doses: cadence.doses });
  }
  const [first, second] = cadence.options;
  const years = first.everyMonths / 12;
  if (!Number.isInteger(years)) {
    return t(`${KEY}.cadence.months`, { months: first.everyMonths });
  }
  if (first.upToMonths !== null) {
    return t(`${KEY}.cadence.yearsUpTo`, {
      years,
      upTo: first.upToMonths / 12,
    });
  }
  return second
    ? t(`${KEY}.cadence.yearsOr`, { years, second: second.everyMonths / 12 })
    : t(`${KEY}.cadence.years`, { years });
}

function ageText(
  { minAge: min, maxAge: max, cadence }: CheckupRecommendation,
  t: Translator,
): string | null {
  // Bare numbers read as ages only behind a rhythm.
  const AGE = `${KEY}.${cadence.kind === "open" ? "age" : "ageShort"}`;
  if (min !== null && max !== null) return t(`${AGE}.range`, { min, max });
  if (min !== null) return t(`${AGE}.from`, { min });
  return max !== null ? t(`${AGE}.under`, { below: max + 1 }) : null;
}

/**
 * The cervical screening goes by the test it asks for, which depends on the
 * age and the country: a smear, a smear with an HPV test, or either.
 */
export function recommendationName(
  item: Pick<CheckupRecommendation, "id" | "cadence">,
  t: Translator,
): string {
  if (item.id === "cervical_cancer" && item.cadence.kind === "interval") {
    const tests = item.cadence.options.map((option) => option.method);
    return t(`${KEY}.names.cervical_cancer.${tests.join("_or_")}`);
  }
  return t(`${KEY}.names.${item.id}`);
}

export function recommendationMeta(
  item: CheckupRecommendation,
  t: Translator,
  locale: Locale,
): string {
  const line = [
    cadenceText(item, t),
    ageText(item, t),
    item.condition ? t(`${KEY}.condition.${item.condition}`) : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
  return capitalise(line, locale);
}
