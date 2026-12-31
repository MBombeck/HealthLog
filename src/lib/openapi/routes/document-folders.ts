/**
 * OpenAPI route table for the folder sources (`/api/documents/folders/*`,
 * #1617): a Google Drive folder shared with a service account, or a folder on
 * this server below `DOCUMENT_FOLDER_ROOT`, read for new documents on a
 * schedule.
 *
 * Every operation is cookie-only (declared as `cookieAuth` by `./transport`): a
 * Bearer, even a `["*"]` one, is refused 403 `documents.folders.browserOnly`,
 * and so is a request acting on another person's record. The native client
 * does not use these routes. Request bodies reuse the runtime Zod schemas.
 */
import type { ZodOpenApiObject } from "zod-openapi";
import { z } from "zod/v4";

import {
  DOCUMENT_FOLDER_KINDS,
  DOCUMENT_FOLDER_OUTCOMES,
} from "@/lib/documents/folders/types";
import {
  driveFolderSaveSchema,
  serverFolderSaveSchema,
} from "@/lib/validations/document-folders";

import { dataEnvelope, errorEnvelope, stdResponses } from "./shared";

const kindParameter = {
  name: "kind",
  in: "path" as const,
  required: true,
  description:
    "`drive` (a Google Drive folder) or `server` (a folder on this server).",
  schema: { type: "string" as const, enum: ["drive", "server"] },
};

const sourceSchema = z
  .object({
    kind: z.enum(DOCUMENT_FOLDER_KINDS),
    folderRef: z
      .string()
      .describe(
        "The Drive folder id, or the path below the server's folder root (empty for the root itself).",
      ),
    serviceAccountEmail: z
      .string()
      .nullable()
      .describe(
        "The service account the Drive folder is shared with, read from its key; null for a server folder.",
      ),
    hasKey: z
      .boolean()
      .describe(
        "A service account key is stored. False for a server folder, and for a Drive folder restored from a backup until the key is entered again. The key itself is never returned.",
      ),
    enabled: z.boolean(),
    lastAttemptAt: z.string().nullable(),
    lastOutcome: z
      .enum(DOCUMENT_FOLDER_OUTCOMES)
      .nullable()
      .describe(
        "How the last read ended. `ok` read the whole folder; `some_failed` did too, but could not store every file and tries those again with the next read; `more_pending` stopped at the per-read or per-hour cap, left a server file that had only just changed, or found a Health Connect export the import could not take yet, and is due again in an hour; the rest are failures with a growing backoff.",
      ),
    lastImportedCount: z
      .number()
      .int()
      .describe(
        "New files of the last read: documents stored, and one for a Health Connect export handed to its import.",
      ),
    nextAttemptAt: z.string(),
  })
  .meta({ id: "DocumentFolderSource" });

const statusSchema = z
  .object({
    driveAvailable: z
      .boolean()
      .describe("A Google Drive folder can be set up (Documents is on)."),
    serverAvailable: z
      .boolean()
      .describe(
        "A folder on this server can be set up: Documents is on, the operator set `DOCUMENT_FOLDER_ROOT`, and the caller is an administrator.",
      ),
    sources: z.array(sourceSchema),
  })
  .meta({ id: "DocumentFoldersStatus" });

const refusal = {
  description:
    "`documents.folders.browserOnly` for a Bearer caller, `sharing.not_permitted` while acting on another person's record, `module.disabled` when Documents is off, or `documents.folders.adminOnly` for a server folder saved by someone who is not an administrator.",
  content: { "application/json": { schema: errorEnvelope } },
};

export const documentFolderPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/documents/folders": {
    get: {
      tags: ["Documents"],
      summary: "Folder sources: availability and the caller's folders",
      description:
        "Which kinds of folder the caller can set up and the folders already stored, never with a key. No request leaves the server. Needs neither the Documents module nor the server's folder root, so a stored folder can always be removed. Cookie session only; not delegable.",
      responses: {
        "200": {
          description: "The caller's folder sources.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                statusSchema,
                "DocumentFoldersStatusEnvelope",
              ),
            },
          },
        },
        "403": refusal,
        ...stdResponses,
      },
    },
  },
  "/api/documents/folders/{kind}": {
    put: {
      tags: ["Documents"],
      summary: "Save a folder documents are read from",
      description:
        "`drive`: the folder id or its `https://drive.google.com/drive/folders/<id>` link, and the service account's JSON key as text (required on the first save, optional afterwards, which keeps the stored key). Only the key's address, key id and private key are kept, sealed with AES-256-GCM; the token endpoint is fixed, whatever the key file names. The folder is checked with the key before anything is stored. `server`: the path below `DOCUMENT_FOLDER_ROOT`, resolved on real paths; it must be a folder inside the root (a symlink leading out of it is refused). Administrators only. Read only either way: HealthLog never writes to or deletes from the folder. Ten saves an hour per person. Cookie session only; not delegable.",
      parameters: [kindParameter],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: z.union([driveFolderSaveSchema, serverFolderSaveSchema]),
          },
        },
      },
      responses: {
        "200": {
          description: "Saved. The folder, without its key.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                sourceSchema,
                "DocumentFolderSourceEnvelope",
              ),
            },
          },
        },
        "403": refusal,
        "404": {
          description:
            "Unknown kind, or `documents.folders.serverUnavailable` when the operator has not set `DOCUMENT_FOLDER_ROOT`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "422": {
          description:
            "The folder cannot be used, with the reason in `meta.errorCode`: `documents.folders.invalid_folder`, `invalid_key` (not a service account key), `key_required` (first save without a key), `auth_refused` (Google refused the key), `api_disabled` (the Drive API is off in the key's project), `folder_not_found` (absent, or not shared with the service account), `not_a_folder`, `root_missing`; or body validation.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "`documents.folders.rate_limited`: too many saves, or Google kept answering 429 while the folder was checked.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "502": {
          description:
            "`documents.folders.upstream_error` or `documents.folders.unreachable`: Google Drive could not answer the check.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
      },
    },
    delete: {
      tags: ["Documents"],
      summary: "Remove a folder documents are read from",
      description:
        "Deletes the caller's folder of this kind, and its key with it. Documents already imported stay in the vault. Works with Documents switched off. `deleted` is false when there was nothing to delete. Cookie session only; not delegable.",
      parameters: [kindParameter],
      responses: {
        "200": {
          description: "Removed, or there was nothing to remove.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({ deleted: z.boolean() })
                  .meta({ id: "DocumentFolderDelete" }),
                "DocumentFolderDeleteEnvelope",
              ),
            },
          },
        },
        "403": refusal,
        "404": {
          description: "Unknown kind.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
      },
    },
  },
  "/api/documents/folders/{kind}/read": {
    post: {
      tags: ["Documents"],
      summary: "Read a folder now",
      description:
        "Marks the caller's folder due (and switches it back on when it was paused) and queues one run of the scheduled read; no download runs in the request. Follow the outcome through `GET /api/documents/folders`. A read stores at most 25 new documents, and an account's folders at most 100 an hour; past either the folder reads `more_pending` and is due again in an hour. Six reads an hour per person. Cookie session only; not delegable.",
      parameters: [kindParameter],
      responses: {
        "202": {
          description: "Queued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z
                  .object({ queued: z.literal(true) })
                  .meta({ id: "DocumentFolderReadQueued" }),
                "DocumentFolderReadQueuedEnvelope",
              ),
            },
          },
        },
        "403": refusal,
        "404": {
          description:
            "Unknown kind, `documents.folders.notConfigured` (no folder of this kind), or `documents.folders.serverUnavailable`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description: "`documents.folders.rate_limited`: too many reads.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "503": {
          description: "The background worker is not running.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
      },
    },
  },
};
