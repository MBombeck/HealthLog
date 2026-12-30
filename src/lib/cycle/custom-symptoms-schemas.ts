/** Request schemas of the custom cycle symptoms. */
import { z } from "zod/v4";

import {
  CUSTOM_SYMPTOM_CATEGORY_KEY,
  CUSTOM_SYMPTOM_ICON_ALLOWLIST,
} from "@/lib/cycle/custom-symptoms-shared";

const ICON_SET = new Set<string>(CUSTOM_SYMPTOM_ICON_ALLOWLIST);

const labelSchema = z
  .string()
  .trim()
  .min(1, "Label must not be empty")
  .max(40, "Label must be at most 40 characters");

const iconSchema = z
  .string()
  .refine((v) => ICON_SET.has(v), "Unknown icon")
  .nullish();

/** POST body — create a custom symptom. */
export const createCustomSymptomSchema = z.object({
  label: labelSchema,
  icon: iconSchema,
  // Reserved for a future per-symptom category choice; v1 pins everything to
  // the `custom` category, so a supplied value other than `custom` is rejected.
  categoryKey: z.literal(CUSTOM_SYMPTOM_CATEGORY_KEY).optional(),
});

/** PATCH body — update a custom symptom (every field optional). */
export const updateCustomSymptomSchema = z
  .object({
    label: labelSchema.optional(),
    icon: iconSchema,
    isActive: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.label !== undefined || v.icon !== undefined || v.isActive !== undefined,
    "At least one field is required",
  );
