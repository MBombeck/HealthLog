import { useDisplayTimezone } from "@/lib/i18n/context";
import { userDayKey } from "@/lib/tz/format";

/**
 * The last day a log can belong to: today, or the recovery day when the
 * episode ended before today. The recovery day is read in the profile zone,
 * the zone the server reads it in.
 */
export function lastLoggableDay(
  today: string,
  resolvedAt: string | null | undefined,
  timeZone: string,
): string {
  if (!resolvedAt) return today;
  const resolvedDay = userDayKey(new Date(resolvedAt), timeZone);
  return resolvedDay < today ? resolvedDay : today;
}

/** `lastLoggableDay` in the viewer's profile zone. */
export function useLastLoggableDay(
  today: string,
  resolvedAt: string | null | undefined,
): string {
  return lastLoggableDay(today, resolvedAt, useDisplayTimezone());
}
