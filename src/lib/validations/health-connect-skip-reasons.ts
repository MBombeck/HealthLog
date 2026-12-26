import { HC_SESSION_PARTS } from "@/lib/validations/health-connect-workout-detail";
import { INVALID_PART_REASONS } from "@/lib/workouts/omit-invalid-parts";

/**
 * Every reason a batch result can carry on `skipped` or `rejected`, and the
 * ones beside a stored exercise session (`invalid_…`). The phone
 * counts per type what the server did not store and shows the reason, so the
 * list is the contract it maps from; `hc-skip-reasons.test.ts` holds it
 * against every reason the write path emits, in both directions.
 */
export const HC_SKIP_REASONS = [
  // A reading HealthLog already has, from this or another source.
  "same_reading_other_source",
  "same_instant_exists",
  "profile_height_set",
  "hour_already_raw",
  "folded_window",
  "stale",
  "lower_than_stored",
  "would_lose_nutrients",
  "day_logged_elsewhere",
  "heavier_flow_same_day",
  // Removed in HealthLog; a sync does not bring it back.
  "deleted_in_healthlog",
  "excluded",
  "deleted",
  // Switched off, or arriving through a direct integration.
  "type_not_wanted",
  "cycle_module_off",
  "nutrients_module_off",
  "skipped_package",
  // Not usable as sent.
  "out_of_range",
  "malformed",
  // The part of a stored exercise session that was left out.
  ...HC_SESSION_PARTS.map((part) => INVALID_PART_REASONS[part]),
  "no_value",
  "unknown_stage",
  "out_of_bed",
  "unmapped_stage",
  "meal_record",
  "unit_mismatch",
  "unknown_nutrient",
  "value_out_of_range",
  "time_invalid",
  "empty",
  "unwritable",
  // The write failed on the server.
  "write_failed",
  "upsert_failed",
] as const;
