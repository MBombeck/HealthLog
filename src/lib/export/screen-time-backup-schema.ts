/**
 * The screen-time slice of the backup payload schema.
 *
 * Part of the screen-time backup domain, beside its export and restore.
 * Loaded only through `src/lib/validations/backup.ts`, which composes every
 * slice into `backupPayloadSchema` on first use (the schema is ~12 MB of
 * heap; see `backup-schema-lazy-guard.test.ts`).
 */
import { z } from "zod/v4";
import { base64BytesSchema, isoDateTime } from "@/lib/export/backup-schema-kit";

/**
 * One local day of phone usage. The per-app level travels sealed on a
 * disaster-recovery file (`appsEncrypted`) and readable on a portable one
 * (`apps`); a day without an app level carries neither.
 */
export const screenTimeDayBackupSchema = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    partial: z.boolean(),
    computedAt: isoDateTime,
    categories: z.record(z.string(), z.number()),
    apps: z
      .array(
        z
          .object({
            package: z.string().min(1),
            label: z.string().nullable().optional(),
            category: z.string().min(1),
            minutes: z.number(),
          })
          .passthrough(),
      )
      .nullable()
      .optional(),
    appsEncrypted: base64BytesSchema.nullable().optional(),
    createdAt: isoDateTime.optional(),
    updatedAt: isoDateTime.optional(),
  })
  .passthrough();
