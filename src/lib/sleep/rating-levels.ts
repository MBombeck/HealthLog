/**
 * The levels of the person's own night rating, shared by the server
 * (`rating.ts`) and every surface that shows them. Pure, no database.
 */
export const SLEEP_RATING_TYPE = "SLEEP_QUALITY_SELF" as const;
export const SLEEP_RATING_MIN = 1;
export const SLEEP_RATING_MAX = 5;

/** The five levels, best first, as every surface lists them. */
export const SLEEP_RATING_LEVELS = [5, 4, 3, 2, 1] as const;

/** The i18n key of a level's name ("Very good" … "Very poor"). */
export function sleepRatingLabelKey(value: number): string {
  return `insights.sleep.rating.level${Math.round(value)}`;
}

const EXTERNAL_ID_PREFIX = "sleep-rating:";

/** `sleep-rating:<wakeDay>`: the one row of a night. */
export function sleepRatingExternalId(wakeDay: string): string {
  return `${EXTERNAL_ID_PREFIX}${wakeDay}`;
}

/** The wake day a rating row names, or null for any other external id. */
export function sleepRatingDay(externalId: string | null): string | null {
  return externalId?.startsWith(EXTERNAL_ID_PREFIX)
    ? externalId.slice(EXTERNAL_ID_PREFIX.length)
    : null;
}
