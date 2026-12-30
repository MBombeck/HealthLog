/**
 * `/api/documents/folders/{kind}` (#1617) — one folder documents are read
 * from, `drive` (a Google Drive folder shared with a service account) or
 * `server` (a folder below the operator's `DOCUMENT_FOLDER_ROOT`).
 *
 *   PUT    save the folder. Drive: the folder id or link, and on the first
 *          save (or to replace it) the service account's JSON key, which is
 *          sealed at rest and never returned. The folder is checked live with
 *          the key before anything is stored, and the answer says why when it
 *          is not usable (key refused, Drive API off, folder not shared, not a
 *          folder). Server: the path below the root, resolved on real paths
 *          and refused unless it is a folder inside the root. A new folder,
 *          a new key or a resumed folder is queued for a read at once.
 *   DELETE forget the folder (and its key). Documents already imported stay.
 *
 * Cookie-only and owner-only; a server folder also needs an administrator.
 * The audit rows carry the kind and closed facts, never the key or a path.
 */
import type { NextRequest } from "next/server";

import { apiHandler, requireSelfAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import { DriveClient, DriveError } from "@/lib/documents/folders/drive-client";
import {
  openServiceAccountKey,
  parseServiceAccountKey,
  sealServiceAccountKey,
  type ServiceAccountKey,
} from "@/lib/documents/folders/drive-key";
import {
  admitFolderCaller,
  FOLDER_DTO_SELECT,
  folderKindParam,
  toFolderDto,
} from "@/lib/documents/folders/route-support";
import {
  normaliseFolderRef,
  resolveServerFolder,
} from "@/lib/documents/folders/server-folder";
import {
  driveFolderIdFrom,
  type DocumentFolderKind,
  type DocumentFolderOutcome,
} from "@/lib/documents/folders/types";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { DOCUMENT_FOLDER_READ_QUEUE } from "@/lib/jobs/registry/maintenance-file-imports";
import { annotate } from "@/lib/logging/context";
import { checkRateLimit } from "@/lib/rate-limit";
import {
  driveFolderSaveSchema,
  serverFolderSaveSchema,
} from "@/lib/validations/document-folders";

export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ kind: string }> };

const SAVE_LIMIT = 10;
const SAVE_WINDOW_MS = 60 * 60 * 1000;

/** How a refused save reads, by the outcome that refused it. */
function refusal(
  outcome:
    DocumentFolderOutcome | "invalid_key" | "invalid_folder" | "key_required",
): Response {
  const status =
    outcome === "rate_limited"
      ? 429
      : outcome === "upstream_error" || outcome === "unreachable"
        ? 502
        : 422;
  return apiError("The folder cannot be used.", status, {
    errorCode: `documents.folders.${outcome}`,
  });
}

interface SavedFolder {
  folderRef: string;
  serviceAccountEmail: string | null;
  sealedKey: string | undefined;
  keyChanged: boolean;
}

async function prepareDrive(
  request: NextRequest,
  existing: {
    folderRef: string;
    serviceAccountKeyEncrypted: string | null;
  } | null,
): Promise<{ saved: SavedFolder; enabled: boolean } | Response> {
  const parsed = await parseJsonBody(request, driveFolderSaveSchema, {
    maxBytes: 24 * 1024,
    message: "Invalid folder details",
  });
  if (!parsed.ok) return parsed.error;
  const folderId = driveFolderIdFrom(parsed.data.folder);
  if (!folderId) return refusal("invalid_folder");

  let key: ServiceAccountKey | null = null;
  if (parsed.data.serviceAccountKey !== undefined) {
    const read = parseServiceAccountKey(parsed.data.serviceAccountKey);
    if (!read.ok) return refusal("invalid_key");
    key = read.key;
  } else if (existing?.serviceAccountKeyEncrypted) {
    key = openServiceAccountKey(existing.serviceAccountKeyEncrypted);
  }
  if (!key) return refusal("key_required");

  // Tested before it is stored: a key Google refuses, a Drive API that is
  // switched off in the key's project and a folder not shared with the
  // account are each named, instead of failing six hours later.
  try {
    await new DriveClient(key).checkFolder(folderId);
  } catch (err) {
    if (err instanceof DriveError) return refusal(err.outcome);
    throw err;
  }
  const keyChanged = parsed.data.serviceAccountKey !== undefined;
  return {
    enabled: parsed.data.enabled,
    saved: {
      folderRef: folderId,
      serviceAccountEmail: key.clientEmail,
      sealedKey: keyChanged ? sealServiceAccountKey(key) : undefined,
      keyChanged,
    },
  };
}

async function prepareServer(
  request: NextRequest,
): Promise<{ saved: SavedFolder; enabled: boolean } | Response> {
  const parsed = await parseJsonBody(request, serverFolderSaveSchema, {
    maxBytes: 4 * 1024,
    message: "Invalid folder details",
  });
  if (!parsed.ok) return parsed.error;
  const ref = normaliseFolderRef(parsed.data.folder);
  if (ref === null) return refusal("invalid_folder");
  const resolved = await resolveServerFolder(ref);
  if (!resolved.ok) return refusal(resolved.reason);
  return {
    enabled: parsed.data.enabled,
    saved: {
      folderRef: ref,
      serviceAccountEmail: null,
      sealedKey: undefined,
      keyChanged: false,
    },
  };
}

export const PUT = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const auth = await requireSelfAuth();
    const kind = await folderKindParam(params);
    if (kind instanceof Response) return kind;
    const refused = await admitFolderCaller(auth, kind);
    if (refused) return refused;
    const userId = auth.user.id;
    annotate({ action: { name: "documents.folders.save" }, meta: { kind } });

    const rl = await checkRateLimit(
      `documents-folder-save:${userId}`,
      SAVE_LIMIT,
      SAVE_WINDOW_MS,
    );
    if (!rl.allowed) return refusal("rate_limited");

    const existing = await prisma.documentFolderSource.findUnique({
      where: { userId_kind: { userId, kind } },
      select: {
        id: true,
        folderRef: true,
        serviceAccountKeyEncrypted: true,
        enabled: true,
      },
    });
    const prepared =
      kind === "GOOGLE_DRIVE"
        ? await prepareDrive(request, existing)
        : await prepareServer(request);
    if (prepared instanceof Response) return prepared;
    const { saved, enabled } = prepared;

    const moved = !existing || existing.folderRef !== saved.folderRef;
    const resumed = existing !== null && !existing.enabled && enabled;
    const now = new Date();
    const fresh = {
      folderRef: saved.folderRef,
      serviceAccountEmail: saved.serviceAccountEmail,
      serviceAccountKeyEncrypted: saved.sealedKey ?? null,
      enabled,
      nextAttemptAt: now,
    };
    const row = existing
      ? await prisma.documentFolderSource.update({
          where: { id: existing.id },
          data: {
            folderRef: saved.folderRef,
            serviceAccountEmail: saved.serviceAccountEmail,
            ...(saved.sealedKey
              ? { serviceAccountKeyEncrypted: saved.sealedKey }
              : {}),
            enabled,
            // A new folder, a new key or a resumed folder is read at once,
            // with the backoff reset; a new folder's export is read fresh.
            ...(moved ? { lastExportChecksum: null } : {}),
            ...(moved || saved.keyChanged || resumed
              ? { nextAttemptAt: now, consecutiveFailures: 0 }
              : {}),
          },
          select: FOLDER_DTO_SELECT,
        })
      : // Another device may have saved the first one meanwhile.
        await prisma.documentFolderSource.upsert({
          where: { userId_kind: { userId, kind } },
          create: { userId, kind, ...fresh },
          update: {
            ...fresh,
            lastExportChecksum: null,
            consecutiveFailures: 0,
          },
          select: FOLDER_DTO_SELECT,
        });

    // A folder that is due now is read now, not at the next hourly pass.
    if (enabled && (moved || saved.keyChanged || resumed)) {
      await getGlobalBoss()
        ?.send(DOCUMENT_FOLDER_READ_QUEUE, {})
        .catch(() => null);
    }
    await auditLog("documents.folders.save", {
      userId,
      ipAddress: getClientIp(request),
      details: { kind, enabled, keyChanged: saved.keyChanged, moved },
    });
    return apiSuccess(toFolderDto(row));
  },
);

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const auth = await requireSelfAuth();
    const kind: DocumentFolderKind | Response = await folderKindParam(params);
    if (kind instanceof Response) return kind;
    const refused = await admitFolderCaller(auth, kind, { needsModule: false });
    if (refused) return refused;
    annotate({ action: { name: "documents.folders.delete" }, meta: { kind } });
    const { count } = await prisma.documentFolderSource.deleteMany({
      where: { userId: auth.user.id, kind },
    });
    if (count > 0) {
      await auditLog("documents.folders.delete", {
        userId: auth.user.id,
        ipAddress: getClientIp(request),
        details: { kind },
      });
    }
    return apiSuccess({ deleted: count > 0 });
  },
);
