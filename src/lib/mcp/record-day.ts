/**
 * How this wire states a moment of the record: as the person's clock read it,
 * with its offset from UTC. The day of a moment is `userDayKey`, the day of a
 * column that also holds plain dates `dateOnlyInstantKey`.
 */
import { formatInUserTz } from "@/lib/tz/format";

export function localInstant(value: Date | string, timezone: string): string {
  return formatInUserTz(new Date(value), timezone, "iso-with-offset");
}
