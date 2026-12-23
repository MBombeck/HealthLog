/**
 * How this wire states a moment of the record: which calendar day it was for
 * the person, and what their clock read.
 *
 * A linked visit used to be dated by its UTC day while the visit itself was
 * titled by the person's own, so one appointment carried two dates. Every day
 * an MCP answer prints goes through {@link recordDay}, every time a tool lists
 * through {@link localInstant}.
 */
import { dateOnlyInstantKey } from "@/lib/tz/date-only";
import { formatInUserTz, userDayKey } from "@/lib/tz/format";

/**
 * The person's calendar day of a stored moment.
 *
 * `instant`: a point in time and nothing else (a visit, the onset of a
 * condition). `date`: a column that also holds plain dates, stored at noon or
 * midnight UTC (a document's date, a medication's start, a vaccination, a lab
 * draw): a plain date reads as itself in every zone, any other moment as the
 * person's day.
 */
export function recordDay(
  value: Date | string,
  kind: "instant" | "date",
  timezone: string,
): string {
  const at = new Date(value);
  return kind === "instant"
    ? userDayKey(at, timezone)
    : dateOnlyInstantKey(at, timezone);
}

/** An instant as the person's clock read it, with its offset from UTC. */
export function localInstant(value: Date | string, timezone: string): string {
  return formatInUserTz(new Date(value), timezone, "iso-with-offset");
}
