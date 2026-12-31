/**
 * Shared vocabulary of the folder sources (#1617): the two kinds, the closed
 * outcomes of a read, and the shape a source leaves the server in. A
 * zero-dependency leaf, so the client card, the OpenAPI registry, the routes
 * and the worker import one list.
 */

/** The kinds of folder a person can point HealthLog at. */
export const DOCUMENT_FOLDER_KINDS = ["GOOGLE_DRIVE", "SERVER_FOLDER"] as const;
export type DocumentFolderKind = (typeof DOCUMENT_FOLDER_KINDS)[number];

/** The lowercase path segment for each kind (`/api/documents/folders/{slug}`). */
export const DOCUMENT_FOLDER_SLUGS = {
  drive: "GOOGLE_DRIVE",
  server: "SERVER_FOLDER",
} as const satisfies Record<string, DocumentFolderKind>;
export type DocumentFolderSlug = keyof typeof DOCUMENT_FOLDER_SLUGS;

export function folderKindFromSlug(
  slug: string | undefined,
): DocumentFolderKind | null {
  return slug && Object.hasOwn(DOCUMENT_FOLDER_SLUGS, slug)
    ? DOCUMENT_FOLDER_SLUGS[slug as DocumentFolderSlug]
    : null;
}

/**
 * How one read of a folder ended. `ok` read the whole folder; `some_failed`
 * did too, but could not store every file and tries those again; `more_pending`
 * stopped at the per-pass or per-hour cap, left a file on this server that had
 * only just changed, or found a Health Connect export the import could not
 * take yet, and is due again in an hour. The rest are failures, each with a
 * growing backoff.
 */
export const DOCUMENT_FOLDER_OUTCOMES = [
  "ok",
  "some_failed",
  "more_pending",
  "auth_refused",
  "api_disabled",
  "key_missing",
  "folder_not_found",
  "not_a_folder",
  "rate_limited",
  "upstream_error",
  "unreachable",
  "root_missing",
  "quota_exceeded",
] as const;
export type DocumentFolderOutcome = (typeof DOCUMENT_FOLDER_OUTCOMES)[number];

/** Outcomes that are not a failure of the folder. */
export const DOCUMENT_FOLDER_SUCCESS: ReadonlySet<DocumentFolderOutcome> =
  new Set(["ok", "some_failed", "more_pending"]);

/** A source as every route may show it: never the key. */
export interface DocumentFolderSourceDto {
  kind: DocumentFolderKind;
  /** The Drive folder id, or the path below the server's folder root. */
  folderRef: string;
  /** The service account the Drive folder is shared with; null otherwise. */
  serviceAccountEmail: string | null;
  /** A Drive key is stored. False after a restore, until it is entered again. */
  hasKey: boolean;
  enabled: boolean;
  lastAttemptAt: string | null;
  lastOutcome: DocumentFolderOutcome | null;
  /** Documents stored, and one for a Health Connect export handed over. */
  lastImportedCount: number;
  nextAttemptAt: string;
}

export interface DocumentFoldersStatusDto {
  /** Google Drive can be set up (the documents module is on). */
  driveAvailable: boolean;
  /**
   * A folder on this server can be set up: the operator set
   * `DOCUMENT_FOLDER_ROOT` and the caller is an administrator.
   */
  serverAvailable: boolean;
  sources: DocumentFolderSourceDto[];
}

/**
 * The file types a folder read takes, by name. The vault's own magic-byte
 * check still decides on the bytes; a file whose name is not on this list is
 * never downloaded at all.
 */
export const DOCUMENT_FOLDER_EXTENSIONS: readonly string[] = [
  ".pdf",
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".heic",
  ".heif",
  ".tif",
  ".tiff",
];

const ZIP_MIME_TYPES = ["application/zip", "application/x-zip-compressed"];

/**
 * `archive` is a ZIP: a Health Connect export if it holds one
 * (`./health-export.ts`), whatever its name, and nothing to HealthLog if not.
 */
export type FolderFileRole = "document" | "archive";

/**
 * What a file found in a folder is to HealthLog, by its name and, where the
 * folder knows it, its type; null skips it.
 */
export function folderFileRole(
  name: string,
  mimeType = "",
): FolderFileRole | null {
  const lower = name.trim().toLowerCase();
  if (lower.startsWith(".")) return null;
  const dot = lower.lastIndexOf(".");
  const extension = dot > 0 ? lower.slice(dot) : "";
  if (DOCUMENT_FOLDER_EXTENSIONS.includes(extension)) return "document";
  return extension === ".zip" || ZIP_MIME_TYPES.includes(mimeType)
    ? "archive"
    : null;
}

/** Drive folder ids: letters, digits, `_` and `-`. */
export const DRIVE_FOLDER_ID = /^[A-Za-z0-9_-]{10,128}$/;

/**
 * The folder id in what a person pasted: the id itself, or a Drive folder
 * link (`https://drive.google.com/drive/folders/<id>`, with or without
 * `/u/0/` and a query). Null when neither.
 */
export function driveFolderIdFrom(value: string): string | null {
  const trimmed = value.trim();
  if (DRIVE_FOLDER_ID.test(trimmed)) return trimmed;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.hostname !== "drive.google.com") {
    return null;
  }
  const match = /\/folders\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname);
  if (match && DRIVE_FOLDER_ID.test(match[1])) return match[1];
  const id = url.searchParams.get("id");
  return id && DRIVE_FOLDER_ID.test(id) ? id : null;
}
