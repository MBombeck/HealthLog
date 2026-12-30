/**
 * A recommendation in words, from the structured cadence and ages the server
 * publishes: "Every 2 years, from age 35".
 */
import type { CheckupRecommendation } from "@/lib/checkups/recommendations";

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
  { minAge: min, maxAge: max }: CheckupRecommendation,
  t: Translator,
): string | null {
  if (min !== null && max !== null) return t(`${KEY}.age.range`, { min, max });
  if (min !== null) return t(`${KEY}.age.from`, { min });
  return max !== null ? t(`${KEY}.age.upTo`, { max }) : null;
}

export function recommendationName(
  item: Pick<CheckupRecommendation, "id">,
  t: Translator,
): string {
  return t(`${KEY}.names.${item.id}`);
}

export function recommendationMeta(
  item: CheckupRecommendation,
  t: Translator,
): string {
  const line = [
    cadenceText(item, t),
    ageText(item, t),
    item.condition ? t(`${KEY}.condition.${item.condition}`) : null,
  ]
    .filter((part) => part !== null)
    .join(", ");
  return line.charAt(0).toUpperCase() + line.slice(1);
}
