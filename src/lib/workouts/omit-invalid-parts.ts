/**
 * The one rule for a workout sent with a part that cannot be read: a
 * heart-rate series, a GPS track, Apple's zones or a set of figures is an
 * extra beside the session, so a broken one costs only itself. The workout is stored without
 * it and its answer names what was left out. Used by the workout batch
 * (`batch-ingest-parse.ts`), a session of the Health Connect sync
 * (`@/lib/health-connect/parse-record`) and the FIT import.
 *
 * A part is left out whole, never thinned to the points that were valid. A
 * stored series reads as the session's heart rate, so one with holes would
 * give a mean, a peak and zone times nobody measured. It would also stay: the
 * workout batch keeps the first series and track, so a thinned one would keep
 * the whole one out when the phone sends it again.
 */
import type { z } from "zod/v4";

/** A part's `reason` in the answer; the first in this order names the entry. */
export const INVALID_PART_REASONS = {
  samples: "invalid_samples",
  route: "invalid_route",
  totals: "invalid_totals",
  heartRateZones: "invalid_heart_rate_zones",
} as const;

export type WorkoutPart = keyof typeof INVALID_PART_REASONS;

/** What an answer says about the parts left out; nothing when none were. */
export function omittedAnswer(parts: readonly WorkoutPart[] | undefined): {
  reason?: string;
  omitted?: WorkoutPart[];
} {
  if (!parts || parts.length === 0) return {};
  return { reason: INVALID_PART_REASONS[parts[0]!], omitted: [...parts] };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `value` without the `parts` the schema refuses. What else is wrong with it
 * stays, for the caller's own parse to refuse.
 */
export function omitInvalidParts<P extends WorkoutPart>(
  schema: z.ZodType,
  value: unknown,
  parts: readonly P[],
): { value: unknown; omitted: P[] } {
  if (!isRecord(value)) return { value, omitted: [] };
  const kept = { ...value };
  const omitted = new Set<P>();
  // Checks across fields run only once every field parses, so leaving one
  // part out can bring up the fault of the next. Each pass removes a part.
  for (;;) {
    const parsed = schema.safeParse(kept);
    if (parsed.success) break;
    const faulty = parts.filter(
      (part) =>
        !omitted.has(part) &&
        parsed.error.issues.some((issue) => issue.path[0] === part),
    );
    if (faulty.length === 0) break;
    for (const part of faulty) {
      delete kept[part];
      omitted.add(part);
    }
  }
  return { value: kept, omitted: parts.filter((part) => omitted.has(part)) };
}
