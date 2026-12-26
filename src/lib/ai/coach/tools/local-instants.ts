/**
 * The times a Coach turn hands the model, on the person's own clock.
 *
 * The readers hand out stored instants ("2026-12-25T08:30:00.000Z"). A model
 * that repeats such a time to someone in Berlin names the wrong hour, and one
 * that converts it writes a figure the number check finds nowhere in the
 * record. With the offset in it, the time reads as the person knows it.
 */
import { isLabDateOnly } from "@/lib/labs/reading-day";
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
 * Where a lab reading states when it was taken: the labs block, and an event
 * of the day view. Only there does noon or midnight UTC stand for a date
 * without a time of day; every other record holds the real instant.
 */
const isLabTime = (key: string, record: object) =>
  key === "takenAt" ||
  key === "firstTakenAt" ||
  (key === "at" && "kind" in record && record.kind === "labResult");

/** A copy: the result may share its rows with the cached snapshot. */
function localised(value: unknown, tz: string, labTime = false): unknown {
  if (isInstant(value)) {
    return labTime && isLabDateOnly(value)
      ? value
      : formatInUserTz(new Date(value), tz);
  }
  if (Array.isArray(value)) return value.map((item) => localised(item, tz));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      localised(item, tz, isLabTime(key, value)),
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
