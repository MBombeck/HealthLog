/**
 * The Health Connect export among a folder's archives (#1617).
 *
 * The scheduled export is called `Health Connect.zip` only until a copy, a
 * sync client, a translation or the person names it otherwise, so an archive
 * is known by what it holds: the one member the import reads
 * (`selectHealthConnectDbEntry`). A ZIP lists its members at its end, so the
 * last {@link TAIL_BYTES} answer that without fetching the rest. An archive
 * that is something else goes on the vault's source-key ledger and is not
 * opened again until it changes; nobody is told about it. One that Drive
 * refuses to hand out, or that the import is certain to refuse, goes there
 * too, and counts as a failed file once.
 *
 * Only the newest export counts. Each one is a copy of the phone's whole
 * database, and the import writes a changed value over the stored one without
 * asking which is later, so an older export after a newer one would bring old
 * values back. "Newest" is when the content last changed (Drive's
 * `modifiedTime`, not `createdTime`: the phone writes over the same file
 * every time), and a read never goes behind the export it last handed over.
 */
import { rm } from "node:fs/promises";

import { prisma } from "@/lib/db";
import {
  checkedHealthConnectDbEntry,
  selectHealthConnectDbEntry,
} from "@/lib/import/health-connect/db-member";
import { queueStagedHealthConnectImport } from "@/lib/import/health-connect/queue-staged";
import { REMOTE_MAX_BYTES } from "@/lib/import/health-connect/remote-fetch";
import { readCentralDirectory } from "@/lib/import/unzip-export-xml";

import { DriveFileRefused } from "./drive-client";

/** The end record with the longest comment, and room for the directory. */
export const TAIL_BYTES = 64 * 1024 + 1024;
/** The shortest ZIP there is: an end record and nothing else. */
const MIN_ZIP_BYTES = 22;
/** Unknown archives one read looks into at most. */
export const ARCHIVES_PER_READ = 25;

/** An archive in the folder, of either kind. */
export interface FolderArchive {
  /** Its ledger key: the place in the folder and the state it is in. */
  key: string;
  /** Drive's MD5, or size and time of change on this server. */
  checksum: string;
  size: number;
  /** When its content last changed, epoch ms. */
  modifiedMs: number;
  /** The bytes from `start` to the end; null when the file is gone. */
  readFrom(start: number): Promise<Buffer | null>;
  /** The whole archive in a temp file; null when it is gone or grew past the cap. */
  stage(): Promise<{ path: string; bytes: number; sha256: string } | null>;
}

/** An export past the size cap, or refused on what its directory says alone. */
class UnreadableExport extends Error {
  override name = "UnreadableExport";
}

/** Whether the archive holds a Health Connect database; null when it is gone. */
async function holdsExport(archive: FolderArchive): Promise<boolean | null> {
  const start = Math.max(0, archive.size - TAIL_BYTES);
  const tail = await archive.readFrom(start);
  if (!tail) return null;
  let members: ReturnType<typeof readCentralDirectory>;
  try {
    members = readCentralDirectory(tail, start);
  } catch {
    // No ZIP, an encrypted one, or one with more members than the end holds.
    return false;
  }
  if (!selectHealthConnectDbEntry(members)) return false;
  if (archive.size > REMOTE_MAX_BYTES) throw new UnreadableExport();
  try {
    checkedHealthConnectDbEntry(members);
  } catch {
    throw new UnreadableExport();
  }
  return true;
}

/** No later read of the same bytes comes out differently. */
const isFinal = (err: unknown) =>
  err instanceof UnreadableExport ||
  (err instanceof DriveFileRefused && err.lasting);

/** The stored mark of the export last handed over: `<checksum>@<epoch ms>`. */
function parseMark(mark: string | null): { checksum: string; ms: number } {
  const [checksum = "", ms = "0"] = (mark ?? "").split("@");
  return { checksum, ms: Number(ms) || 0 };
}

/** A clock that ran ahead must not lock out the exports after this one. */
function markOf(archive: FolderArchive): string {
  const ms = Math.trunc(Math.min(archive.modifiedMs, Date.now()));
  return `${archive.checksum}@${ms}`;
}

export interface ExportSearch {
  userId: string;
  sourceSystem: string;
  sourceInstance: string;
  /** The mark the last read left (`DocumentFolderSource.lastExportChecksum`). */
  mark: string | null;
  /** Told of an archive that could not be opened; the search goes on. */
  onFailure(err: unknown): void;
}

export interface ExportFound {
  /**
   * `queued`: a new export is on its way in. `waiting`: one is there and the
   * import could not take it yet, or archives are left to look into.
   */
  outcome: "none" | "queued" | "waiting";
  mark: string | null;
}

/** Find the newest export and hand it to the Health Connect import. */
export async function takeNewestExport(
  archives: readonly FolderArchive[],
  search: ExportSearch,
): Promise<ExportFound> {
  const last = parseMark(search.mark);
  const none: ExportFound = { outcome: "none", mark: search.mark };
  const candidates = archives
    .filter((a) => a.size >= MIN_ZIP_BYTES && a.modifiedMs >= last.ms)
    .sort((a, b) => b.modifiedMs - a.modifiedMs);
  if (candidates.length === 0) return none;

  const { userId, sourceSystem, sourceInstance } = search;
  const dismissed = await prisma.documentImportKey.findMany({
    where: {
      userId,
      sourceSystem,
      sourceInstance,
      sourceId: { in: candidates.map((a) => a.key) },
    },
    select: { sourceId: true },
  });
  const known = new Set(dismissed.map((row) => row.sourceId));
  const dismiss = (sourceId: string) =>
    prisma.documentImportKey.createMany({
      data: [{ userId, sourceSystem, sourceInstance, sourceId }],
      skipDuplicates: true,
    });

  let opened = 0;
  for (const archive of candidates) {
    if (known.has(archive.key)) continue;
    if (archive.checksum === last.checksum) {
      // A copy of the last export: one between the two is still new.
      if (last.ms > 0 && archive.modifiedMs > last.ms) continue;
      return { outcome: "none", mark: markOf(archive) };
    }
    if (opened >= ARCHIVES_PER_READ) return { ...none, outcome: "waiting" };
    opened += 1;
    let found: boolean | null;
    try {
      found = await holdsExport(archive);
    } catch (err) {
      search.onFailure(err);
      if (isFinal(err)) await dismiss(archive.key);
      continue;
    }
    if (found) {
      const result = await handOver(archive, search);
      // Dated in the future it would stay the newest for as long as it lies
      // there; taken once, it is out of the way of the exports after it.
      if (result.mark !== search.mark && archive.modifiedMs > Date.now()) {
        await dismiss(archive.key);
      }
      return result;
    }
    if (found === false) await dismiss(archive.key);
  }
  return none;
}

async function handOver(
  archive: FolderArchive,
  search: ExportSearch,
): Promise<ExportFound> {
  const staged = await archive.stage();
  if (!staged) throw new Error("the export could not be read");
  let queued: Awaited<ReturnType<typeof queueStagedHealthConnectImport>>;
  try {
    queued = await queueStagedHealthConnectImport({
      userId: search.userId,
      filePath: staged.path,
      bytes: staged.bytes,
      sha256: staged.sha256,
    });
  } catch (err) {
    // Nothing took the staged file, so nothing will remove it.
    await rm(staged.path, { force: true });
    throw err;
  }
  // Remembered only once an import holds it; a busy account or a missing
  // worker leaves it to the next read.
  if (queued.outcome !== "queued" && queued.outcome !== "idempotent") {
    return { outcome: "waiting", mark: search.mark };
  }
  return {
    outcome: queued.outcome === "queued" ? "queued" : "none",
    mark: markOf(archive),
  };
}
