/**
 * One record of a Health Connect batch, validated. The app takes every item
 * answer as final and never sends a rejected record again, so an exercise
 * session whose totals, curve or route cannot be read is stored without that
 * part, as the workout batch does it (`omitInvalidParts`).
 */
import {
  hcExerciseRecordSchema,
  hcRecordSchema,
  type HcRecord,
} from "@/lib/validations/health-connect-sync";
import { HC_SESSION_PARTS } from "@/lib/validations/health-connect-workout-detail";
import {
  isRecord,
  omitInvalidParts,
  type WorkoutPart,
} from "@/lib/workouts/omit-invalid-parts";

/** The record and the parts left out of it; null when it is malformed. */
export function parseHcRecord(
  raw: unknown,
): { record: HcRecord; omitted: readonly WorkoutPart[] } | null {
  const { value, omitted } =
    isRecord(raw) && raw.type === "ExerciseSessionRecord"
      ? omitInvalidParts(hcExerciseRecordSchema, raw, HC_SESSION_PARTS)
      : { value: raw, omitted: [] };
  const parsed = hcRecordSchema.safeParse(value);
  return parsed.success ? { record: parsed.data, omitted } : null;
}
