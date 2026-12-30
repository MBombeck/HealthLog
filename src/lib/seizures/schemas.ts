/** Request schemas of the seizure diary (`./shared.ts`). */
import { z } from "zod/v4";

import { validateEntryInstant } from "@/lib/validations/entry-instant";
import { isoDateTime } from "@/lib/validations/datetime";

import { SEIZURE_ILAE_TYPES } from "./ilae";
import {
  SEIZURE_ONSET_PRECISIONS,
  SEIZURE_DURATION_SOURCES,
  SEIZURE_CERTAINTIES,
  SEIZURE_SLEEP_STATES,
  SEIZURE_OBSERVATIONS,
  SEIZURE_FUNCTION_STATES,
  SEIZURE_SEMIOLOGY,
  SEIZURE_TRIGGERS,
  SEIZURE_POSTICTAL,
  SEIZURE_INJURIES,
  SEIZURE_EMERGENCIES,
  SEIZURE_OBSERVER_ROLES,
  SEIZURE_EVENT_SOURCES,
  SEIZURE_RESCUE_ROUTES,
  SEIZURE_RESCUE_EFFECTS,
  MAX_DIARY_DAYS,
  SEIZURE_LABEL_MAX,
  SEIZURE_PLAN_MAX,
  SEIZURE_NOTE_MAX,
  type SeizureDurationSource,
} from "./shared";

const idSchema = z.string().min(1).max(40);
const ilaeTypeSchema = z.enum(SEIZURE_ILAE_TYPES);

const labelSchema = z
  .string()
  .trim()
  .min(1, "Label must not be empty")
  .max(SEIZURE_LABEL_MAX);

/** Absent leaves a field alone; null or an empty string clears it. */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v === "" ? null : v));

const durationSchema = z.number().int().min(0).max(86_400);
const doseAmountSchema = z.number().positive().max(100_000);
const doseUnitSchema = z.string().trim().min(1).max(20);

const instantSchema = validateEntryInstant(
  isoDateTime()
    .transform((s) => new Date(s))
    .pipe(z.date()),
);

export const seizureTypeCreateSchema = z.object({
  label: labelSchema,
  ilaeType: ilaeTypeSchema,
  usualDurationSec: z.number().int().min(1).max(86_400).nullish(),
  rescuePlan: optionalText(SEIZURE_PLAN_MAX),
  rescueMedicationId: idSchema.nullish(),
  rescueDoseAmount: doseAmountSchema.nullish(),
  rescueDoseUnit: doseUnitSchema.nullish(),
  rescueRoute: z.enum(SEIZURE_RESCUE_ROUTES).nullish(),
});

export const seizureTypeUpdateSchema = seizureTypeCreateSchema
  .partial()
  .extend({
    archived: z.boolean().optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
  })
  .refine(
    (v) => Object.values(v).some((x) => x !== undefined),
    "At least one field is required",
  );

export const seizureRescueDoseCreateSchema = z.object({
  /** An as-needed medication of the record. Omit for a dose given by EMS. */
  medicationId: idSchema.nullish(),
  /** Required when no medication is linked; ignored when one is. */
  medicationName: z.string().trim().min(1).max(120).nullish(),
  doseAmount: doseAmountSchema.nullish(),
  doseUnit: doseUnitSchema.nullish(),
  route: z.enum(SEIZURE_RESCUE_ROUTES).nullish(),
  givenAt: instantSchema,
  givenBy: z.enum(SEIZURE_OBSERVER_ROLES).nullish(),
  effect: z.enum(SEIZURE_RESCUE_EFFECTS).optional(),
  seizureEndedAt: instantSchema.nullish(),
});

export const seizureRescueDoseUpdateSchema = z
  .object({
    effect: z.enum(SEIZURE_RESCUE_EFFECTS).optional(),
    seizureEndedAt: instantSchema.nullish(),
    givenBy: z.enum(SEIZURE_OBSERVER_ROLES).nullish(),
    route: z.enum(SEIZURE_RESCUE_ROUTES).nullish(),
  })
  .refine(
    (v) => Object.values(v).some((x) => x !== undefined),
    "At least one field is required",
  );

const eventFields = {
  typeProfileId: idSchema.nullish(),
  ilaeType: ilaeTypeSchema.nullish(),
  onsetAt: instantSchema,
  onsetPrecision: z.enum(SEIZURE_ONSET_PRECISIONS).optional(),
  durationSec: durationSchema.nullish(),
  durationSource: z.enum(SEIZURE_DURATION_SOURCES).optional(),
  count: z.number().int().min(1).max(500).optional(),
  certainty: z.enum(SEIZURE_CERTAINTIES).optional(),
  sleepState: z.enum(SEIZURE_SLEEP_STATES).optional(),
  observableManifestations: z.enum(SEIZURE_OBSERVATIONS).nullish(),
  responsiveness: z.enum(SEIZURE_FUNCTION_STATES).nullish(),
  recall: z.enum(SEIZURE_FUNCTION_STATES).nullish(),
  semiology: z.array(z.enum(SEIZURE_SEMIOLOGY)).max(14).optional(),
  semiologyNote: optionalText(SEIZURE_NOTE_MAX),
  aura: optionalText(SEIZURE_NOTE_MAX),
  triggers: z.array(z.enum(SEIZURE_TRIGGERS)).max(10).optional(),
  postictalMinutes: z.number().int().min(0).max(10_080).nullish(),
  postictal: z.array(z.enum(SEIZURE_POSTICTAL)).max(7).optional(),
  injuries: z.array(z.enum(SEIZURE_INJURIES)).max(7).optional(),
  incontinence: z.boolean().nullish(),
  emergency: z.enum(SEIZURE_EMERGENCIES).optional(),
  witnessed: z.boolean().nullish(),
  witnessRole: z.enum(SEIZURE_OBSERVER_ROLES).nullish(),
  witnessNote: optionalText(SEIZURE_NOTE_MAX),
  source: z.enum(SEIZURE_EVENT_SOURCES).optional(),
  note: optionalText(SEIZURE_NOTE_MAX),
};

/**
 * A duration and its source agree: UNKNOWN carries no duration, and an
 * explicitly cleared duration cannot claim to be timed or estimated.
 */
function durationConsistent(v: {
  durationSec?: number | null;
  durationSource?: SeizureDurationSource;
}): boolean {
  if (v.durationSource === "UNKNOWN") return v.durationSec == null;
  if (v.durationSec === null && v.durationSource !== undefined) return false;
  return true;
}

/** On a new seizure an absent duration is no duration. */
function createDurationConsistent(v: {
  durationSec?: number | null;
  durationSource?: SeizureDurationSource;
}): boolean {
  if (v.durationSec == null) {
    return v.durationSource === undefined || v.durationSource === "UNKNOWN";
  }
  return durationConsistent(v);
}

export const seizureEventCreateSchema = z
  .object({
    ...eventFields,
    /** Doses given during this seizure, written with it (the quick log). */
    rescueDoses: z.array(seizureRescueDoseCreateSchema).max(5).optional(),
  })
  .refine(createDurationConsistent, {
    message: "A duration of unknown source must be empty",
    path: ["durationSec"],
  });

export const seizureEventUpdateSchema = z
  .object({ ...eventFields, onsetAt: instantSchema.optional() })
  .partial()
  .refine(durationConsistent, {
    message: "A duration of unknown source must be empty",
    path: ["durationSec"],
  })
  .refine(
    (v) => Object.values(v).some((x) => x !== undefined),
    "At least one field is required",
  );

export const seizureSettingsUpdateSchema = z.object({
  clusterCount: z.number().int().min(2).max(20),
  clusterWindowHours: z.number().int().min(1).max(168),
});

export const seizureDiaryQuerySchema = z
  .object({
    from: isoDateTime().optional(),
    to: isoDateTime().optional(),
  })
  .refine((v) => !v.from || !v.to || Date.parse(v.from) <= Date.parse(v.to), {
    message: "`from` must not be after `to`",
    path: ["from"],
  })
  .refine(
    (v) =>
      !v.from ||
      !v.to ||
      Date.parse(v.to) - Date.parse(v.from) <= MAX_DIARY_DAYS * 86_400_000,
    { message: "The period is too long", path: ["to"] },
  );
