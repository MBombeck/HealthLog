/**
 * A folder on this server as a document source (#1617).
 *
 *   DOCUMENT_FOLDER_ROOT=/srv/healthlog-inbox
 *
 * The operator names one directory (mounted into the container); an
 * administrator then picks a folder at or below it for their own account.
 * Anything that syncs files onto the server (rclone, Syncthing, a Nextcloud
 * client) feeds it without a network hop in between.
 *
 * Containment is decided on real paths, not on the strings typed: the root
 * and the chosen folder are both resolved with `realpath`, and the folder must
 * be the root or lie inside it. Every file is resolved again before it is
 * read, so a symlink in the folder that points out of the root (`/etc/passwd`,
 * another account's folder elsewhere) is skipped, not followed. The final
 * open refuses a symlink outright (`O_NOFOLLOW`), and the size cap is checked
 * on the opened file, not on the listing. Only files directly in the folder
 * are read; subfolders are not walked. Nothing is ever written or deleted.
 *
 * Unset, or not an absolute path, the server folder source does not exist.
 * Read directly from `process.env` so the compose-whitelist guard sees it.
 */
import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  open,
  opendir,
  realpath,
  stat,
  type FileHandle,
} from "node:fs/promises";
import { isAbsolute, join, normalize, relative, sep } from "node:path";

import { folderFileRole, type FolderFileRole } from "./types";

/** Longest folder path a source may store. */
export const SERVER_FOLDER_REF_MAX = 1024;
/**
 * Documents, and beside them archives, a read looks at, in name order, after
 * the names a read takes are picked out: a folder with more holds the later
 * ones back until earlier files leave the folder.
 */
export const SERVER_FOLDER_MAX_ENTRIES = 2000;

/** The operator's root, or null when the source is switched off. */
export function documentFolderRoot(): string | null {
  const raw = process.env.DOCUMENT_FOLDER_ROOT?.trim();
  if (!raw || !isAbsolute(raw)) return null;
  return normalize(raw);
}

export function serverFolderAvailable(): boolean {
  return documentFolderRoot() !== null;
}

/**
 * Normalise what a person typed into a folder path relative to the root, or
 * null when it cannot be one: an absolute path, a `..` segment, a NUL byte, a
 * backslash. The empty string is the root itself.
 */
export function normaliseFolderRef(value: string): string | null {
  const trimmed = value.trim().replace(/^\/+|\/+$/g, "");
  if (trimmed.length > SERVER_FOLDER_REF_MAX) return null;
  if (/[\0\\]/.test(trimmed)) return null;
  if (trimmed === "" || trimmed === ".") return "";
  const segments = trimmed.split("/").filter((s) => s !== "" && s !== ".");
  if (segments.some((s) => s === "..")) return null;
  return segments.join("/");
}

/** `child` is `parent` or lies inside it (both real, absolute paths). */
export function isContained(parent: string, child: string): boolean {
  if (child === parent) return true;
  const rel = relative(parent, child);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

export type ResolvedFolder =
  | { ok: true; root: string; folder: string }
  | { ok: false; reason: "root_missing" | "folder_not_found" | "not_a_folder" };

/** The real folder a stored ref names, held inside the real root. */
export async function resolveServerFolder(
  folderRef: string,
  root: string | null = documentFolderRoot(),
): Promise<ResolvedFolder> {
  if (!root) return { ok: false, reason: "root_missing" };
  let realRoot: string;
  try {
    realRoot = await realpath(/*turbopackIgnore: true*/ root);
  } catch {
    return { ok: false, reason: "root_missing" };
  }
  const ref = normaliseFolderRef(folderRef);
  if (ref === null) return { ok: false, reason: "folder_not_found" };
  let folder: string;
  try {
    folder = await realpath(/*turbopackIgnore: true*/ join(realRoot, ref));
  } catch {
    return { ok: false, reason: "folder_not_found" };
  }
  // A symlinked folder that leads out of the root reads as absent: it is not
  // a folder this source may name.
  if (!isContained(realRoot, folder)) {
    return { ok: false, reason: "folder_not_found" };
  }
  try {
    if (!(await stat(folder)).isDirectory()) {
      return { ok: false, reason: "not_a_folder" };
    }
  } catch {
    return { ok: false, reason: "folder_not_found" };
  }
  try {
    // A folder of another user's (0700 on the host) resolves and lists
    // nothing: opening it is the only thing that says so.
    await (await opendir(/*turbopackIgnore: true*/ folder)).close();
  } catch {
    return { ok: false, reason: "root_missing" };
  }
  return { ok: true, root: realRoot, folder };
}

/** One file directly in the folder, as the read sees it. */
export interface ServerFolderFile {
  /** The file's name in the folder. */
  name: string;
  /** Its real path, inside the root. */
  path: string;
  size: number;
  mtimeMs: number;
  role: FolderFileRole;
}

/**
 * The files directly in the folder whose names a read takes, sorted by name.
 * A symlink is followed only when its target is a regular file inside the
 * root; directories, sockets and everything else are skipped. Documents come
 * first, then archives.
 */
export async function listServerFolder(resolved: {
  root: string;
  folder: string;
}): Promise<ServerFolderFile[]> {
  // Filter first, on names alone, then cap: entries a read would never take
  // do not use up the cap.
  const picked: Array<{ name: string; role: FolderFileRole }> = [];
  const dir = await opendir(/*turbopackIgnore: true*/ resolved.folder);
  for await (const entry of dir) {
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const role = folderFileRole(entry.name);
    if (!role) continue;
    picked.push({ name: entry.name, role });
  }
  picked.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const files: ServerFolderFile[] = [];
  const capped = (["document", "archive"] as const).flatMap((role) =>
    picked.filter((f) => f.role === role).slice(0, SERVER_FOLDER_MAX_ENTRIES),
  );
  for (const entry of capped) {
    const role = entry.role;
    let real: string;
    try {
      real = await realpath(join(resolved.folder, entry.name));
    } catch {
      continue;
    }
    if (!isContained(resolved.root, real) || real === resolved.root) continue;
    try {
      const info = await stat(real);
      if (!info.isFile()) continue;
      files.push({
        name: entry.name,
        path: real,
        size: info.size,
        mtimeMs: info.mtimeMs,
        role,
      });
    } catch {
      continue;
    }
  }
  return files;
}

export type ServerFileRead =
  | { kind: "bytes"; bytes: Buffer; sha256: string }
  | { kind: "tooLarge" }
  | { kind: "gone" };

/**
 * Open one listed file. The path is the real one `listServerFolder` found; a
 * file swapped for a symlink since then is refused.
 */
export function openServerFile(path: string): Promise<FileHandle> {
  return open(path, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW);
}

/**
 * Read one listed file, holding the cap on the opened file. A file still
 * growing is read one byte past the cap and no further.
 */
export async function readServerFile(
  file: Pick<ServerFolderFile, "path">,
  maxBytes: number,
): Promise<ServerFileRead> {
  let handle;
  try {
    handle = await openServerFile(file.path);
  } catch {
    return { kind: "gone" };
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { kind: "gone" };
    if (info.size > maxBytes) return { kind: "tooLarge" };
    const chunks: Buffer[] = [];
    for await (const chunk of handle.createReadStream({
      start: 0,
      end: maxBytes,
      autoClose: false,
    })) {
      chunks.push(chunk as Buffer);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.byteLength > maxBytes) return { kind: "tooLarge" };
    return {
      kind: "bytes",
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    };
  } finally {
    await handle.close();
  }
}

/** The file's bytes from `start` to the size it was listed with; null if gone. */
export async function readServerFileFrom(
  file: Pick<ServerFolderFile, "path" | "size">,
  start: number,
): Promise<Buffer | null> {
  const handle = await openServerFile(file.path).catch(() => null);
  if (!handle) return null;
  try {
    const buffer = Buffer.alloc(file.size - start);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start);
    return bytesRead === buffer.length ? buffer : null;
  } finally {
    await handle.close();
  }
}

/**
 * A key for a file as it sits in the folder: its place, size and time of
 * change. It changes when the file does, and it is known without reading it.
 */
export function serverPreKey(
  root: string,
  file: Pick<ServerFolderFile, "path" | "size" | "mtimeMs">,
): string {
  return `p:${createHash("sha256")
    .update(
      `${serverFileKey(root, file.path)}:${file.size}:${Math.trunc(file.mtimeMs)}`,
    )
    .digest("hex")}`;
}

/** A stable, short id for a file's place in the folder. */
export function serverFileKey(root: string, path: string): string {
  return createHash("sha256")
    .update(relative(root, path).split(sep).join("/"))
    .digest("hex")
    .slice(0, 32);
}
