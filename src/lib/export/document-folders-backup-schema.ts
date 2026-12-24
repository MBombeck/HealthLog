/**
 * The folder-sources slice of the backup payload schema (#1617).
 *
 * Part of the folder-sources backup domain, beside its export and restore.
 * Loaded only through `src/lib/validations/backup.ts`, which composes every
 * slice into `backupPayloadSchema` on first use. There is no key field: a
 * service account key never travels in a backup.
 */
import { z } from "zod/v4";

import { isoDateTime } from "@/lib/export/backup-schema-kit";
import { DOCUMENT_FOLDER_KINDS } from "@/lib/documents/folders/types";

export const documentFolderSourceBackupSchema = z.object({
  kind: z.enum(DOCUMENT_FOLDER_KINDS),
  folderRef: z.string().max(1024),
  serviceAccountEmail: z.string().max(320).nullable().default(null),
  enabled: z.boolean().default(true),
  createdAt: isoDateTime.optional(),
});
