/**
 * The bodies of `PUT /api/documents/folders/{kind}` (#1617), field by field.
 * Whether the folder exists, is shared and lies inside the operator's root is
 * decided by the route, not here.
 */
import { z } from "zod/v4";

import { SERVICE_ACCOUNT_KEY_MAX_BYTES } from "@/lib/documents/folders/drive-key";
import { SERVER_FOLDER_REF_MAX } from "@/lib/documents/folders/server-folder";

/** Google Drive: the folder (its id or its link) and the service account key. */
export const driveFolderSaveSchema = z
  .object({
    folder: z.string().trim().min(10).max(2048),
    // Optional on an update, which keeps the stored key.
    serviceAccountKey: z
      .string()
      .min(2)
      .max(SERVICE_ACCOUNT_KEY_MAX_BYTES)
      .optional(),
    enabled: z.boolean().default(true),
  })
  .strict();

/** A folder on this server: the path below `DOCUMENT_FOLDER_ROOT`. */
export const serverFolderSaveSchema = z
  .object({
    folder: z.string().trim().max(SERVER_FOLDER_REF_MAX),
    enabled: z.boolean().default(true),
  })
  .strict();
