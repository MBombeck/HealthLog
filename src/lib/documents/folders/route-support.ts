/**
 * What every folder-source route does before its own work (#1617), and the one
 * shape a source leaves the server in.
 *
 * Admission, after the route's own bare `requireSelfAuth()` (a session or a
 * `["*"]` token; a narrow token and every request acting on another person's
 * record, a managed profile's guardian included, are refused there with 403
 * `sharing.not_permitted`). `requireAuth()` would not do: it admits a managed
 * profile's guardian with the owner's rights (#1615), and a folder source is
 * one person's credential to a system outside HealthLog. Then:
 *
 *   - the transport must be the cookie: a service account key is a credential
 *     to a system outside HealthLog, managed only from a browser session, as
 *     the document archives are;
 *   - writing needs the documents module (reading and removing a stored
 *     source does not, so a key can always be deleted);
 *   - a folder on this server needs the operator's `DOCUMENT_FOLDER_ROOT` and
 *     an administrator: the folder is part of the server's own file system,
 *     so only the person who runs it picks one.
 *
 * {@link toFolderDto} has no field that could carry the key: `hasKey` is a
 * boolean, and the key column is never selected for a response.
 */
import type { AuthContext } from "@/lib/api-handler";
import { apiError } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { isModuleEnabled, requireModuleEnabled } from "@/lib/modules/gate";

import { serverFolderAvailable } from "./server-folder";
import {
  DOCUMENT_FOLDER_OUTCOMES,
  folderKindFromSlug,
  type DocumentFolderKind,
  type DocumentFolderOutcome,
  type DocumentFolderSourceDto,
  type DocumentFoldersStatusDto,
} from "./types";

export async function admitFolderCaller(
  auth: AuthContext,
  kind: DocumentFolderKind | null,
  options: { needsModule?: boolean } = {},
): Promise<Response | null> {
  if (auth.authMethod !== "cookie") {
    return apiError("Folders are managed from a browser session.", 403, {
      errorCode: "documents.folders.browserOnly",
    });
  }
  if (options.needsModule !== false) {
    const gate = await requireModuleEnabled(auth.user.id, "inboundDocuments");
    if (!gate.enabled) return gate.response;
  }
  if (kind === "SERVER_FOLDER" && options.needsModule !== false) {
    if (!serverFolderAvailable()) {
      return apiError("This server has no folder root.", 404, {
        errorCode: "documents.folders.serverUnavailable",
      });
    }
    if (auth.user.role !== "ADMIN") {
      return apiError("Only an administrator sets a server folder.", 403, {
        errorCode: "documents.folders.adminOnly",
      });
    }
  }
  return null;
}

/** The `{kind}` path segment, or a 404 for anything else. */
export async function folderKindParam(
  params: Promise<{ kind: string }>,
): Promise<DocumentFolderKind | Response> {
  const { kind } = await params;
  return folderKindFromSlug(kind) ?? apiError("Unknown folder source.", 404);
}

/** The columns a DTO needs; never the key. */
export const FOLDER_DTO_SELECT = {
  kind: true,
  folderRef: true,
  serviceAccountEmail: true,
  serviceAccountKeyEncrypted: true,
  enabled: true,
  lastAttemptAt: true,
  lastOutcome: true,
  lastImportedCount: true,
  nextAttemptAt: true,
} as const;

interface FolderDtoRow {
  kind: string;
  folderRef: string;
  serviceAccountEmail: string | null;
  serviceAccountKeyEncrypted: string | null;
  enabled: boolean;
  lastAttemptAt: Date | null;
  lastOutcome: string | null;
  lastImportedCount: number;
  nextAttemptAt: Date;
}

function toOutcome(value: string | null): DocumentFolderOutcome | null {
  return (DOCUMENT_FOLDER_OUTCOMES as readonly string[]).includes(value ?? "")
    ? (value as DocumentFolderOutcome)
    : null;
}

export function toFolderDto(row: FolderDtoRow): DocumentFolderSourceDto {
  return {
    kind: row.kind as DocumentFolderKind,
    folderRef: row.folderRef,
    serviceAccountEmail: row.serviceAccountEmail,
    hasKey: row.serviceAccountKeyEncrypted !== null,
    enabled: row.enabled,
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    lastOutcome: toOutcome(row.lastOutcome),
    lastImportedCount: row.lastImportedCount,
    nextAttemptAt: row.nextAttemptAt.toISOString(),
  };
}

/** Everything the settings card shows, for one person. */
export async function readFoldersStatus(
  auth: AuthContext,
): Promise<DocumentFoldersStatusDto> {
  const [rows, documentsOn] = await Promise.all([
    prisma.documentFolderSource.findMany({
      where: { userId: auth.user.id },
      select: FOLDER_DTO_SELECT,
      orderBy: { kind: "asc" },
    }),
    isModuleEnabled(auth.user.id, "inboundDocuments"),
  ]);
  return {
    driveAvailable: documentsOn,
    serverAvailable:
      documentsOn && serverFolderAvailable() && auth.user.role === "ADMIN",
    sources: rows.map(toFolderDto),
  };
}
