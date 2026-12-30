/** Request schemas of the person-defined symptoms (`./shared.ts`). */
import { z } from "zod/v4";

import { validateEntryInstant } from "@/lib/validations/entry-instant";
import { isoDateTime } from "@/lib/validations/datetime";

import {
  SYMPTOM_INTENSITY_MIN,
  SYMPTOM_INTENSITY_MAX,
  MAX_SYMPTOM_EVENTS_PAGE,
  SYMPTOM_ICON_ALLOWLIST,
} from "./shared";

const ICON_SET = new Set<string>(SYMPTOM_ICON_ALLOWLIST);

const labelSchema = z
  .string()
  .trim()
  .min(1, "Label must not be empty")
  .max(40, "Label must be at most 40 characters");

const iconSchema = z
  .string()
  .refine((v) => ICON_SET.has(v), "Unknown icon")
  .nullish();

export const symptomDefinitionCreateSchema = z.object({
  label: labelSchema,
  icon: iconSchema,
});

export const symptomDefinitionUpdateSchema = z
  .object({
    label: labelSchema.optional(),
    icon: iconSchema,
    isActive: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
  })
  .refine(
    (v) =>
      v.label !== undefined ||
      v.icon !== undefined ||
      v.isActive !== undefined ||
      v.sortOrder !== undefined,
    "At least one field is required",
  );

const intensitySchema = z
  .number()
  .int()
  .min(SYMPTOM_INTENSITY_MIN)
  .max(SYMPTOM_INTENSITY_MAX);

const occurredAtSchema = validateEntryInstant(
  isoDateTime()
    .transform((s) => new Date(s))
    .pipe(z.date()),
);

export const symptomEventCreateSchema = z.object({
  definitionId: z.string().min(1).max(40),
  /** Defaults to now. Not in the future beyond the shared 5-minute skew. */
  occurredAt: occurredAtSchema.optional(),
  intensity: intensitySchema,
  note: z.string().trim().max(500).nullish(),
  /**
   * One of the caller's own episodes that is open, or that ran over
   * `occurredAt` (`isEpisodeLinkableAt`).
   */
  episodeId: z.string().min(1).max(40).nullish(),
});

export const symptomEventUpdateSchema = z
  .object({
    occurredAt: occurredAtSchema.optional(),
    intensity: intensitySchema.optional(),
    note: z.string().trim().max(500).nullish(),
    episodeId: z.string().min(1).max(40).nullish(),
  })
  .refine(
    (v) =>
      v.occurredAt !== undefined ||
      v.intensity !== undefined ||
      v.note !== undefined ||
      v.episodeId !== undefined,
    "At least one field is required",
  );

export const symptomEventListQuerySchema = z.object({
  from: isoDateTime().optional(),
  to: isoDateTime().optional(),
  definitionId: z.string().min(1).max(40).optional(),
  episodeId: z.string().min(1).max(40).optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_SYMPTOM_EVENTS_PAGE)
    .default(200),
});
