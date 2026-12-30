/**
 * The times a Coach turn hands the model, on the person's own clock.
 *
 * The readers hand out stored instants ("2026-12-25T08:30:00.000Z"). A model
 * that repeats such a time to someone in Berlin names the wrong hour, and one
 * that converts it writes a figure the number check finds nowhere in the
 * record. With the offset in it, the time reads as the person knows it.
 */
import { isLabDateOnly } from "@/lib/labs/reading-day";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { formatInUserTz } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";

import type { CoachToolResult } from "./run/types";

const UTC_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const isInstant = (value: unknown): value is string | Date =>
  value instanceof Date ||
  (typeof value === "string" && UTC_INSTANT.test(value));

function holdsInstant(value: unknown): boolean {
  if (isInstant(value)) return true;
  if (value === null || typeof value !== "object") return false;
  return Object.values(value).some(holdsInstant);
}

/**
 * Where a record may state a date without a time of day, stored at noon UTC.
 * Every other field holds the real instant.
 *
 *   - a lab reading: the labs block, and its event of the day view;
 *   - when an illness began or ended, taken from a document, an import or the
 *     free text; typed into its own form it is noon on the person's clock.
 */
function mayBeDateOnly(key: string, record: object): "lab" | "illness" | null {
  const kind = key === "at" && "kind" in record ? record.kind : null;
  if (key === "takenAt" || key === "firstTakenAt" || kind === "labResult")
    return "lab";
  if (
    key === "onsetAt" ||
    key === "resolvedAt" ||
    kind === "illnessOnset" ||
    kind === "illnessResolved"
  )
    return "illness";
  return null;
}

const NOON_UTC = /T12:00:00\.000Z$/;

function localInstant(
  value: string | Date,
  tz: string,
  dateOnly: "lab" | "illness" | null,
): string | Date {
  const instant = new Date(value);
  if (dateOnly === "lab" && isLabDateOnly(instant)) return value;
  // The day alone: with an hour it would be one nobody stated, and from UTC+12
  // on the next day. An onset at exactly this instant loses its hour.
  if (dateOnly === "illness" && NOON_UTC.test(instant.toISOString()))
    return dateOnlyKey(instant);
  return formatInUserTz(instant, tz);
}

/** A copy: the result may share its rows with the cached snapshot. */
function localised(
  value: unknown,
  tz: string,
  dateOnly: "lab" | "illness" | null = null,
): unknown {
  if (isInstant(value)) return localInstant(value, tz, dateOnly);
  if (Array.isArray(value)) return value.map((item) => localised(item, tz));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      localised(item, tz, mayBeDateOnly(key, value)),
    ]),
  );
}

/** The same record with its times on the person's clock. */
export async function localInstants<T>(userId: string, record: T): Promise<T> {
  if (!holdsInstant(record)) return record;
  return localised(record, await resolveUserTimezone(userId)) as T;
}

export async function withLocalInstants(
  userId: string,
  result: CoachToolResult,
): Promise<CoachToolResult> {
  const data = await localInstants(userId, result.data);
  return data === result.data ? result : { ...result, data };
}
