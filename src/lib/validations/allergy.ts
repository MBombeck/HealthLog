/**
 * Allergy / intolerance request/response validation (v1.25, W-RECORDS).
 *
 * Source of truth for the `/api/allergies/*` wire contract. The Zod schemas
 * here are reused by the OpenAPI registry so the spec stays single-source.
 * `userId` is NEVER a body field — it is narrowed from the session/Bearer in
 * every route and fed to the Prisma `where`.
 *
 * A structured AllergyIntolerance-style RECORD (not a time-series signal):
 * `substance` is the queryable human label; the free-text reaction
 * description + notes are encrypted at rest (`reactionEncrypted` /
 * `notesEncrypted` Bytes columns). Patient-reported — never a clinical
 * diagnosis the app asserts.
 */
import { z } from "zod/v4";
import { dateOnlyInput } from "@/lib/validations/date-only";

/* ── enums (mirror the Prisma enums) ─────────────────────────────── */

export const allergyCategoryEnum = z.enum([
  "FOOD",
  "MEDICATION",
  "ENVIRONMENT",
  "BIOLOGIC",
  "OTHER",
]);

export const allergyTypeEnum = z.enum(["ALLERGY", "INTOLERANCE"]);

export const allergySeverityEnum = z.enum(["MILD", "MODERATE", "SEVERE"]);

export const allergyStatusEnum = z.enum(["ACTIVE", "INACTIVE", "RESOLVED"]);

/* ── CRUD ─────────────────────────────────────────────────────────── */

/**
 * Create an allergy. `substance` is the user-facing allergen name; the
 * free-text `reaction` + `note` are encrypted at rest. `onsetAt` is optional
 * (unknown when omitted) and date-only: `YYYY-MM-DD` or the instant it took
 * before, stored at 12:00 UTC of the day, not after today in `timeZone`.
 */
export function allergyCreateSchema(timeZone: string) {
  return z.object({
    substance: z.string().min(1).max(160),
    category: allergyCategoryEnum.optional().default("OTHER"),
    type: allergyTypeEnum.optional().default("ALLERGY"),
    severity: allergySeverityEnum.nullable().optional(),
    status: allergyStatusEnum.optional().default("ACTIVE"),
    onsetAt: dateOnlyInput(timeZone).nullable().optional(),
    reaction: z.string().max(2000).nullable().optional(),
    note: z.string().max(2000).nullable().optional(),
  });
}

export type AllergyCreate = z.infer<ReturnType<typeof allergyCreateSchema>>;

/**
 * Edit an allergy — every field optional; an omitted field is left
 * untouched. Rejects unknown keys.
 */
export function allergyUpdateSchema(timeZone: string) {
  return z
    .object({
      substance: z.string().min(1).max(160).optional(),
      category: allergyCategoryEnum.optional(),
      type: allergyTypeEnum.optional(),
      severity: allergySeverityEnum.nullable().optional(),
      status: allergyStatusEnum.optional(),
      onsetAt: dateOnlyInput(timeZone).nullable().optional(),
      reaction: z.string().max(2000).nullable().optional(),
      note: z.string().max(2000).nullable().optional(),
    })
    .strict();
}

export type AllergyUpdate = z.infer<ReturnType<typeof allergyUpdateSchema>>;

/** History/list query — newest-first, bounded. */
export const allergyListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  includeInactive: z.union([z.literal("true"), z.literal("false")]).optional(),
});

export type AllergyListQuery = z.infer<typeof allergyListQuerySchema>;
