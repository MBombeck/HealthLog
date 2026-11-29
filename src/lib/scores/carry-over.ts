/**
 * How long a day score stays current: the sleep score of a night, and the
 * readiness of a morning.
 *
 * A day score belongs to the day it was made for (the night's wake day, the
 * readiness's day) and stays the current value until a newer one exists. The
 * calendar turning over at midnight is not a newer value: at 00:05 the night
 * that woke yesterday is still the latest night, and its score is still the
 * one to show. It goes stale only once a whole day has passed with no newer
 * value, which is the age `TODAY_CLAIM_MAX_AGE_DAYS` already names for a
 * reading that may still support a claim about today: yesterday's value is
 * current, the day before's is history.
 *
 * Days are `YYYY-MM-DD` keys in the person's profile zone, so the rule turns
 * over at their midnight, not the server's. Pure.
 */
import {
  dayKeyAgeInDays,
  isCurrentForTodayClaim,
} from "@/lib/insights/measurement-freshness";

/** Whether a day score made for `day` is still current on `todayKey`. */
export function isScoreDayCurrent(
  day: string | null | undefined,
  todayKey: string,
): boolean {
  if (!day) return false;
  const age = dayKeyAgeInDays(day, todayKey);
  // A night filed in the zone it was slept in can carry a wake day ahead of
  // the profile's today (travel east): it is the newest value, not an old one.
  return age !== null && isCurrentForTodayClaim(Math.max(0, age));
}
