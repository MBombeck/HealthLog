/**
 * The sync-exclusions slice of the backup payload schema.
 *
 * Part of the sync-exclusions backup domain, beside its export and restore.
 * Loaded only through `src/lib/validations/backup.ts`, which composes every
 * slice into `backupPayloadSchema` on first use.
 */
import { z } from "zod/v4";

import { MeasurementSource, MeasurementType } from "@/generated/prisma/enums";
import { isoDateTime } from "@/lib/export/backup-schema-kit";

export const syncExclusionBackupSchema = z.object({
  source: z.enum(MeasurementSource),
  type: z.enum(MeasurementType),
  fromAt: isoDateTime.nullable(),
  toAt: isoDateTime.nullable(),
  createdAt: isoDateTime.optional(),
});
