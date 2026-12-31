/**
 * One read of a folder source (#1617), and the scheduled pass over every
 * folder that is due.
 *
 * What a read does, in order:
 *
 *   1. Lists the files directly in the folder (Drive: the folder shared with
 *      the service account; server: the folder below `DOCUMENT_FOLDER_ROOT`).
 *      Subfolders are not walked. A file is looked at only when its name has
 *      an accepted extension (PDF and the image types), or when it is a ZIP,
 *      which may be a Health Connect export.
 *   2. A document is keyed by where it sits and what it holds: the Drive file
 *      id and Drive's MD5, or a hash of its path and its SHA-256 on this
 *      server. A key the vault already holds is skipped without a download.
 *      A key whose document the person deleted stays deleted: the vault's
 *      source-key ledger answers before the bytes are stored, past the
 *      30-day purge too. The same bytes under a new key (a copy, a rename)
 *      are answered with the document already stored.
 *   3. A new document goes through `ingestDocument`, the upload's own path:
 *      the per-file cap, the magic-byte check (the name only decides whether a
 *      file is downloaded, never what it is), the quota, and the local text
 *      index. No AI reads it on arrival (`aiDeferred`); the person reads one
 *      deliberately, or has its lab values read by rule, from the document.
 *   4. The newest Health Connect export among the ZIPs (`./health-export.ts`),
 *      when it is not the one last handed over, is streamed to a temp file and
 *      queued for the Health Connect import, which imports each file exactly
 *      once however it came. It counts as one new file.
 *
 * Read only: a file deleted or changed in the folder deletes or changes
 * nothing here. A changed file is a new document; the earlier one stays.
 *
 * Limits: at most {@link FOLDER_IMPORTS_PER_PASS} documents a read, and
 * {@link FOLDER_IMPORTS_PER_HOUR} an hour per account across both kinds; a
 * read that stops at either, or finds an export the import cannot take yet, is
 * `more_pending` and due again in an hour. A
 * read of the whole folder is due again in six hours, also when a file in it
 * could not be stored (`some_failed`). A failure backs off from thirty minutes, doubling up to a day. Outcomes are closed codes;
 * nothing from a file or an answer's body is logged or stored.
 */
import { Readable } from "node:stream";

import { ownedByActiveAccount } from "@/lib/account-deletion/active-account";
import { prisma } from "@/lib/db";
import { ingestDocument, type IngestResult } from "@/lib/documents/ingest";
import { findSourceKey, findSourceKeyStates } from "@/lib/documents/source-key";
import { resolveDocumentLimits } from "@/lib/documents/upload-policy";
import {
  REMOTE_MAX_BYTES,
  runWithinBudget,
  streamToFile,
} from "@/lib/import/health-connect/remote-fetch";
import { FanOutTally } from "@/lib/jobs/fan-out-tally";
import { readBoundedBody, BodyTooLargeError } from "@/lib/labs/ocr-upload";
import { annotate, getEvent } from "@/lib/logging/context";
import { isModuleEnabled } from "@/lib/modules/gate";
import { checkRateLimit } from "@/lib/rate-limit";

import {
  DriveClient,
  DriveError,
  type DriveClientOptions,
  type DriveFile,
} from "./drive-client";
import { openServiceAccountKey } from "./drive-key";
import { takeNewestExport, type FolderArchive } from "./health-export";
import {
  listServerFolder,
  openServerFile,
  readServerFile,
  readServerFileFrom,
  resolveServerFolder,
  serverPreKey,
  serverFileKey,
  type ServerFolderFile,
} from "./server-folder";
import {
  DOCUMENT_FOLDER_SUCCESS,
  folderFileRole,
  type DocumentFolderKind,
  type DocumentFolderOutcome,
  type FolderFileRole,
} from "./types";

const HOUR_MS = 3_600_000;
export const FOLDER_SUCCESS_INTERVAL_MS = 6 * HOUR_MS;
export const FOLDER_PENDING_INTERVAL_MS = HOUR_MS;
const BACKOFF_BASE_MS = 30 * 60 * 1000;
const BACKOFF_MAX_MS = 24 * HOUR_MS;
/** Documents one read stores at most. */
export const FOLDER_IMPORTS_PER_PASS = 25;
/** Documents an account's folders store in an hour at most. */
export const FOLDER_IMPORTS_PER_HOUR = 100;

/**
 * A file changed this recently may still be on its way into the folder (a
 * scanner, a network copy), and half of it would be stored as a document of
 * its own. It waits for the next read.
 */
export const SERVER_FILE_SETTLE_MS = 30_000;

/** The instance half of a folder document's source key. */
export const FOLDER_SOURCE_INSTANCE: Record<DocumentFolderKind, string> = {
  GOOGLE_DRIVE: "drive.google.com",
  SERVER_FOLDER: "server",
};

/** When the next read is due after `outcome`. */
export function nextFolderAttempt(
  outcome: DocumentFolderOutcome,
  failures: number,
  now: Date = new Date(),
): Date {
  if (outcome === "ok" || outcome === "some_failed") {
    return new Date(now.getTime() + FOLDER_SUCCESS_INTERVAL_MS);
  }
  if (outcome === "more_pending") {
    return new Date(now.getTime() + FOLDER_PENDING_INTERVAL_MS);
  }
  const wait = Math.min(
    BACKOFF_BASE_MS * 2 ** Math.max(0, failures - 1),
    BACKOFF_MAX_MS,
  );
  return new Date(now.getTime() + wait);
}

export interface FolderSourceRow {
  id: string;
  userId: string;
  kind: string;
  folderRef: string;
  serviceAccountKeyEncrypted: string | null;
  lastExportChecksum: string | null;
  consecutiveFailures: number;
  nextAttemptAt: Date;
}

export const FOLDER_SOURCE_SELECT = {
  id: true,
  userId: true,
  kind: true,
  folderRef: true,
  serviceAccountKeyEncrypted: true,
  lastExportChecksum: true,
  consecutiveFailures: true,
  nextAttemptAt: true,
} as const;

export interface FolderReadDeps {
  drive?: DriveClientOptions;
  /** The operator's root for a server folder; the environment otherwise. */
  serverRoot?: string | null;
}

export interface FolderReadResult {
  outcome: DocumentFolderOutcome;
  imported: number;
  /** Files it went past because they could not be stored; tried again next. */
  filesFailed: number;
}

/** Thrown inside a read to end it on a closed outcome. */
class StopRead extends Error {
  constructor(readonly outcome: DocumentFolderOutcome) {
    super(outcome);
  }
}

/** A document the read may take, whichever kind of folder it came from. */
interface Candidate {
  name: string;
  /** The document's source key, when it is known before reading the bytes. */
  sourceId: string | null;
  /**
   * A key for the file as it sits in the folder (its place, size and time of
   * change), known without reading it. A file that was seen once under it is
   * not read again until it changes.
   */
  preKey: string | null;
  size: number | null;
  /** The bytes, with the key when it could only be known from them. */
  bytes(
    maxBytes: number,
  ): Promise<
    | { kind: "bytes"; bytes: Buffer; sourceId: string }
    | { kind: "tooLarge" }
    | { kind: "gone" }
  >;
}

class ReadState {
  /** Documents stored, and the export once it is queued. */
  imported = 0;
  /** Files that failed for no reason of the folder's. */
  filesFailed = 0;
  /**
   * Something was left for the next read: a file that had only just changed,
   * or an export the import could not take yet.
   */
  waiting = false;
  exportMark: string | null;
  constructor(
    readonly row: FolderSourceRow,
    readonly kind: DocumentFolderKind,
    readonly documentsOn: boolean,
    readonly limits: { maxFileBytes: number; quotaBytes: number },
  ) {
    this.exportMark = row.lastExportChecksum;
  }
}

function storedOutcome(result: IngestResult): "stored" | "skipped" | "quota" {
  if (result.kind === "stored") return "stored";
  if (result.kind === "quotaExceeded") return "quota";
  return "skipped";
}

/** Outcomes of an ingest that will come out the same on every later read. */
const FINAL_KINDS: ReadonlySet<IngestResult["kind"]> = new Set([
  "stored",
  "duplicate",
  "sourceKey",
  "tooLarge",
  "empty",
  "unsupportedType",
]);

/** Remember that a key was dealt with, so no later read opens the file. */
async function rememberSeen(
  state: ReadState,
  sourceId: string | null,
): Promise<void> {
  if (!sourceId) return;
  await prisma.documentImportKey.createMany({
    data: [
      {
        userId: state.row.userId,
        sourceSystem: state.kind,
        sourceInstance: FOLDER_SOURCE_INSTANCE[state.kind],
        sourceId,
      },
    ],
    skipDuplicates: true,
  });
}

async function takeDocument(state: ReadState, file: Candidate): Promise<void> {
  if (state.imported >= FOLDER_IMPORTS_PER_PASS) {
    throw new StopRead("more_pending");
  }
  // A file that no read will take is remembered, not looked at again.
  if (file.size !== null && file.size > state.limits.maxFileBytes) {
    await rememberSeen(state, file.preKey ?? file.sourceId);
    return;
  }
  const got = await file.bytes(state.limits.maxFileBytes);
  if (got.kind === "tooLarge") {
    await rememberSeen(state, file.preKey ?? file.sourceId);
  }
  if (got.kind !== "bytes") return;
  // A server file's key needs its bytes; ask before storing anything.
  if (file.sourceId === null) {
    const held = await findSourceKey(
      state.row.userId,
      state.kind,
      got.sourceId,
      FOLDER_SOURCE_INSTANCE[state.kind],
    );
    if (held) {
      await rememberSeen(state, file.preKey);
      return;
    }
  }
  // Only a file that is about to be stored counts against the hour.
  const rate = await checkRateLimit(
    `documents-folder:${state.row.userId}`,
    FOLDER_IMPORTS_PER_HOUR,
    HOUR_MS,
  );
  if (!rate.allowed) throw new StopRead("more_pending");
  const result = await ingestDocument({
    userId: state.row.userId,
    scoped: false,
    ipAddress: null,
    bytes: got.bytes,
    filename: file.name,
    title: null,
    kind: null,
    documentDate: null,
    episodeIds: [],
    encounterIds: [],
    sourceSystem: state.kind,
    sourceId: got.sourceId,
    sourceInstance: FOLDER_SOURCE_INSTANCE[state.kind],
    aiDeferred: true,
    sourceKeyChecked: true,
    limits: state.limits,
    // Never asked while `aiDeferred` holds; closed all the same, so a later
    // change to the ingest cannot open a model path for a folder read.
    documentAi: async () => ({
      available: false,
      reason: "not_permitted_for_record",
      onDeviceAllowed: false,
    }),
  });
  const stored = storedOutcome(result);
  if (stored === "quota") throw new StopRead("quota_exceeded");
  if (stored === "stored") state.imported += 1;
  if (FINAL_KINDS.has(result.kind)) {
    // The document keeps its own key; a refused file has none, so its key is
    // the ledger entry that stops the next read from opening it again.
    const refused = !["stored", "duplicate", "sourceKey"].includes(result.kind);
    await rememberSeen(state, file.preKey ?? (refused ? file.sourceId : null));
  }
}

/** One file must not hold back the ones behind it; the next read retries it. */
function noteFailedFile(state: ReadState, err: unknown): void {
  state.filesFailed += 1;
  // The name only: a message can carry the file's own.
  getEvent()?.addWarning(
    `document_folder_file_failed: ${err instanceof Error ? err.name : "unknown"}`,
  );
}

async function takeDocuments(
  state: ReadState,
  files: Candidate[],
): Promise<void> {
  // Keys known before a download are asked about a page at a time.
  const known = new Set<string>();
  const keyed = files.flatMap((f) =>
    [f.sourceId, f.preKey].filter((id): id is string => id !== null),
  );
  if (keyed.length > 0) {
    const states = await findSourceKeyStates(
      state.row.userId,
      state.kind,
      keyed,
      FOLDER_SOURCE_INSTANCE[state.kind],
    );
    for (const id of states.keys()) known.add(id);
  }
  for (const file of files) {
    if (file.sourceId && known.has(file.sourceId)) continue;
    if (file.preKey && known.has(file.preKey)) continue;
    try {
      await takeDocument(state, file);
    } catch (err) {
      if (err instanceof StopRead || err instanceof DriveError) throw err;
      noteFailedFile(state, err);
    }
  }
}

async function takeExport(
  state: ReadState,
  archives: FolderArchive[],
): Promise<void> {
  const onFailure = (err: unknown) => {
    if (err instanceof DriveError) throw err;
    noteFailedFile(state, err);
  };
  try {
    const found = await takeNewestExport(archives, {
      userId: state.row.userId,
      sourceSystem: state.kind,
      sourceInstance: FOLDER_SOURCE_INSTANCE[state.kind],
      mark: state.exportMark,
      onFailure,
    });
    state.exportMark = found.mark;
    if (found.outcome === "queued") state.imported += 1;
    if (found.outcome === "waiting") state.waiting = true;
  } catch (err) {
    onFailure(err);
  }
}

/** What one page of a folder holds for a read. */
interface FolderPage {
  documents: Candidate[];
  archives: FolderArchive[];
}

/**
 * Documents page by page, then the newest export of the whole folder. A cap or
 * a full store that ends the documents does not hold the export back.
 */
async function takeAll(
  state: ReadState,
  pages: AsyncIterable<FolderPage> | Iterable<FolderPage>,
): Promise<void> {
  const archives: FolderArchive[] = [];
  let stopped: StopRead | null = null;
  for await (const page of pages) {
    archives.push(...page.archives);
    if (stopped || !state.documentsOn) continue;
    try {
      await takeDocuments(state, page.documents);
    } catch (err) {
      if (!(err instanceof StopRead)) throw err;
      stopped = err;
    }
  }
  await takeExport(state, archives);
  if (stopped) throw stopped;
}

function driveDocument(
  client: DriveClient,
  file: DriveFile,
  sourceId: string,
): Candidate {
  return {
    name: file.name,
    sourceId,
    preKey: null,
    size: file.size,
    async bytes(maxBytes) {
      const response = await client.download(file.id);
      const declared = Number(response.headers.get("content-length") ?? 0);
      if (declared > maxBytes) {
        await response.body?.cancel().catch(() => {});
        return { kind: "tooLarge" };
      }
      try {
        const bytes = await readBoundedBody(response.body, maxBytes);
        return { kind: "bytes", bytes: Buffer.from(bytes), sourceId };
      } catch (err) {
        if (err instanceof BodyTooLargeError) return { kind: "tooLarge" };
        throw new DriveError("unreachable");
      }
    },
  };
}

function driveArchive(
  client: DriveClient,
  file: DriveFile,
  checksum: string,
): FolderArchive {
  const size = file.size ?? 0;
  return {
    key: `${file.id}:${checksum}`,
    checksum,
    size,
    modifiedMs: file.modifiedMs,
    async readFrom(start) {
      const response = await client.download(file.id, start);
      try {
        return Buffer.from(await readBoundedBody(response.body, size - start));
      } catch {
        throw new DriveError("unreachable");
      }
    },
    async stage() {
      if (size > REMOTE_MAX_BYTES) return null;
      const response = await client.download(file.id);
      try {
        return await streamToFile(response.body as ReadableStream<Uint8Array>);
      } catch {
        throw new DriveError("unreachable");
      }
    },
  };
}

function drivePage(client: DriveClient, files: DriveFile[]): FolderPage {
  const page: FolderPage = { documents: [], archives: [] };
  for (const file of files) {
    const role = folderFileRole(file.name, file.mimeType);
    const md5 = file.md5Checksum;
    // Google's own formats (Docs, Sheets) have no bytes to read and no MD5.
    if (!role || !md5) continue;
    if (role === "archive") page.archives.push(driveArchive(client, file, md5));
    else page.documents.push(driveDocument(client, file, `${file.id}:${md5}`));
  }
  return page;
}

async function readDrive(
  state: ReadState,
  deps: FolderReadDeps,
): Promise<void> {
  if (!state.row.serviceAccountKeyEncrypted) throw new StopRead("key_missing");
  let key: ReturnType<typeof openServiceAccountKey> = null;
  try {
    key = openServiceAccountKey(state.row.serviceAccountKeyEncrypted);
  } catch {
    // Sealed under an encryption key this server no longer has.
  }
  if (!key) throw new StopRead("key_missing");
  const client = new DriveClient(key, deps.drive);
  const { folderRef } = state.row;
  await client.checkFolder(folderRef);
  async function* pages() {
    for await (const files of client.listFolder(folderRef)) {
      yield drivePage(client, files);
    }
  }
  await takeAll(state, pages());
}

function serverDocument(root: string, file: ServerFolderFile): Candidate {
  return {
    name: file.name,
    sourceId: null,
    preKey: serverPreKey(root, file),
    size: file.size,
    async bytes(maxBytes) {
      const read = await readServerFile(file, maxBytes);
      if (read.kind !== "bytes") return read;
      return {
        kind: "bytes",
        bytes: read.bytes,
        sourceId: `${serverFileKey(root, file.path)}:${read.sha256}`,
      };
    },
  };
}

function serverArchive(root: string, file: ServerFolderFile): FolderArchive {
  return {
    key: serverPreKey(root, file),
    checksum: `${file.size}:${Math.trunc(file.mtimeMs)}`,
    size: file.size,
    modifiedMs: Math.trunc(file.mtimeMs),
    readFrom: (start) => readServerFileFrom(file, start),
    async stage() {
      if (file.size > REMOTE_MAX_BYTES) return null;
      const handle = await openServerFile(file.path).catch(() => null);
      if (!handle) return null;
      return streamToFile(
        Readable.toWeb(
          handle.createReadStream(),
        ) as unknown as ReadableStream<Uint8Array>,
      ).catch(() => null);
    },
  };
}

async function readServer(
  state: ReadState,
  deps: FolderReadDeps,
): Promise<void> {
  const resolved = await resolveServerFolder(
    state.row.folderRef,
    deps.serverRoot,
  );
  if (!resolved.ok) throw new StopRead(resolved.reason);
  const listed = await listServerFolder(resolved);
  // Either way round: a network share's clock may run ahead of this one.
  const files = listed.filter(
    (f) => Math.abs(Date.now() - f.mtimeMs) >= SERVER_FILE_SETTLE_MS,
  );
  state.waiting = files.length < listed.length;
  const { root } = resolved;
  const of = (role: FolderFileRole) => files.filter((f) => f.role === role);
  await takeAll(state, [
    {
      documents: of("document").map((f) => serverDocument(root, f)),
      archives: of("archive").map((f) => serverArchive(root, f)),
    },
  ]);
}

/** Read one folder and stamp its row with the outcome. */
export async function readFolderSource(
  row: FolderSourceRow,
  deps: FolderReadDeps = {},
  now: Date = new Date(),
): Promise<FolderReadResult> {
  const kind = row.kind as DocumentFolderKind;
  const [documentsOn, limits, owner] = await Promise.all([
    isModuleEnabled(row.userId, "inboundDocuments"),
    resolveDocumentLimits(row.userId),
    prisma.user.findUnique({
      where: { id: row.userId },
      select: { role: true },
    }),
  ]);
  const state = new ReadState(row, kind, documentsOn, limits);
  let outcome: DocumentFolderOutcome = "ok";
  let failure: unknown = null;
  try {
    if (kind === "GOOGLE_DRIVE") {
      await readDrive(state, deps);
    } else if (kind === "SERVER_FOLDER" && owner?.role === "ADMIN") {
      await readServer(state, deps);
    } else {
      // A server folder of an account that is no longer an administrator.
      outcome = "root_missing";
    }
    if (outcome === "ok" && state.waiting) outcome = "more_pending";
    // "Nothing new" would hide a file that was there and could not be stored.
    if (outcome === "ok" && state.filesFailed > 0) outcome = "some_failed";
  } catch (err) {
    if (err instanceof StopRead) outcome = err.outcome;
    else if (err instanceof DriveError) outcome = err.outcome;
    else {
      failure = err;
      outcome = kind === "SERVER_FOLDER" ? "root_missing" : "upstream_error";
    }
  }
  const failures = DOCUMENT_FOLDER_SUCCESS.has(outcome)
    ? 0
    : row.consecutiveFailures + 1;
  // Marked due again while this read ran (another folder, a new key, "read
  // now"): the stamp would put that read off for hours and show this outcome
  // for the new folder. Removed meanwhile: nothing left to stamp.
  await prisma.documentFolderSource.updateMany({
    where: { id: row.id, nextAttemptAt: row.nextAttemptAt },
    data: {
      lastAttemptAt: now,
      lastOutcome: outcome,
      lastImportedCount: state.imported,
      consecutiveFailures: failures,
      nextAttemptAt: nextFolderAttempt(outcome, failures, now),
      lastExportChecksum: state.exportMark,
    },
  });
  annotate({
    action: { name: "documents.folder.read" },
    meta: {
      kind,
      outcome,
      imported: state.imported,
      files_failed: state.filesFailed,
      failures,
    },
  });
  // Stamped first, so the card shows a failed read and the next one waits;
  // thrown on, so the job counts it.
  if (failure) throw failure;
  return {
    outcome,
    imported: state.imported,
    filesFailed: state.filesFailed,
  };
}

/** Folders read at the same time in one pass. */
export const FOLDER_READ_CONCURRENCY = 4;
/** How long a pass keeps starting folders (see the Health Connect fetch). */
export const FOLDER_READ_START_BUDGET_MS = 4 * 60 * 1000;

/**
 * Every enabled folder that is due, oldest first, a few at a time. A managed
 * profile's folders are never read: only its owner may set one up, and a
 * profile has none until it is claimed (a claim drops what a guardian stored).
 */
export async function readDueFolderSources(
  now: Date = new Date(),
  limit = 20,
  deps: FolderReadDeps = {},
): Promise<{
  counts: Partial<Record<DocumentFolderOutcome, number>>;
  imported: number;
  tally: FanOutTally;
}> {
  const due = await prisma.documentFolderSource.findMany({
    where: {
      enabled: true,
      nextAttemptAt: { lte: now },
      ...ownedByActiveAccount({ user: { managedProfileAt: null } }),
    },
    orderBy: { nextAttemptAt: "asc" },
    take: limit,
    select: FOLDER_SOURCE_SELECT,
  });
  const tally = new FanOutTally();
  const results = await runWithinBudget(
    due,
    {
      concurrency: FOLDER_READ_CONCURRENCY,
      deadline: Date.now() + FOLDER_READ_START_BUDGET_MS,
    },
    async (row): Promise<FolderReadResult | null> => {
      try {
        const result = await readFolderSource(row, deps, now);
        // A read that went past a file it could not store is no failure of
        // the folder, but the job lists it.
        if (result.filesFailed > 0) tally.fail();
        else tally.ok();
        return result;
      } catch (err) {
        tally.fail();
        getEvent()?.addWarning(
          `document_folder_read_failed: ${err instanceof Error ? err.name : "unknown"}`,
        );
        return null;
      }
    },
  );
  const counts: Partial<Record<DocumentFolderOutcome, number>> = {};
  let imported = 0;
  for (const result of results) {
    if (!result) continue;
    counts[result.outcome] = (counts[result.outcome] ?? 0) + 1;
    imported += result.imported;
  }
  annotate({ meta: { folders_due: due.length, folders_read: results.length } });
  return { counts, imported, tally };
}
