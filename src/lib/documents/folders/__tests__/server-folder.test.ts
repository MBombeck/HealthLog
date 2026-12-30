/**
 * The folder on this server (#1617) against a real temp directory: paths are
 * held inside the root on real paths, a symlink out of it is never followed,
 * only accepted names are listed, and the size cap holds on the opened file.
 */
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  documentFolderRoot,
  listServerFolder,
  normaliseFolderRef,
  openServerFile,
  readServerFile,
  resolveServerFolder,
  serverFileKey,
} from "../server-folder";

let base = "";
let root = "";
let outside = "";

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "healthlog-folder-test-"));
  root = join(base, "root");
  outside = join(base, "outside");
  await mkdir(join(root, "inbox", "nested"), { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(root, "inbox", "lab.pdf"), "%PDF-1.7 lab");
  await writeFile(join(root, "inbox", "photo.JPG"), "jpeg");
  await writeFile(join(root, "inbox", "notes.txt"), "text");
  await writeFile(join(root, "inbox", "Health Connect.zip"), "zip");
  await writeFile(join(root, "inbox", "nested", "deep.pdf"), "%PDF deep");
  await writeFile(join(outside, "secret.pdf"), "%PDF secret");
  // A file symlink and a folder symlink that both lead out of the root.
  await symlink(join(outside, "secret.pdf"), join(root, "inbox", "escape.pdf"));
  await symlink(outside, join(root, "away"));
  // A symlink that stays inside the root is fine.
  await symlink(
    join(root, "inbox", "lab.pdf"),
    join(root, "inbox", "same.pdf"),
  );
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("normaliseFolderRef", () => {
  it("keeps a relative path and refuses one that climbs", () => {
    expect(normaliseFolderRef("/inbox/")).toBe("inbox");
    expect(normaliseFolderRef("a/./b")).toBe("a/b");
    expect(normaliseFolderRef("")).toBe("");
    expect(normaliseFolderRef("../etc")).toBe(null);
    expect(normaliseFolderRef("a/../../b")).toBe(null);
    expect(normaliseFolderRef("a\\b")).toBe(null);
    expect(normaliseFolderRef("a\0b")).toBe(null);
  });
});

describe("documentFolderRoot", () => {
  it("is off unless the variable holds an absolute path", () => {
    const before = process.env.DOCUMENT_FOLDER_ROOT;
    process.env.DOCUMENT_FOLDER_ROOT = "relative/path";
    expect(documentFolderRoot()).toBe(null);
    process.env.DOCUMENT_FOLDER_ROOT = "/srv/inbox";
    expect(documentFolderRoot()).toBe("/srv/inbox");
    delete process.env.DOCUMENT_FOLDER_ROOT;
    expect(documentFolderRoot()).toBe(null);
    if (before !== undefined) process.env.DOCUMENT_FOLDER_ROOT = before;
  });
});

describe("resolveServerFolder", () => {
  it("resolves a folder inside the root", async () => {
    const got = await resolveServerFolder("inbox", root);
    expect(got.ok).toBe(true);
  });

  it("refuses a symlinked folder that leads out of the root", async () => {
    expect(await resolveServerFolder("away", root)).toEqual({
      ok: false,
      reason: "folder_not_found",
    });
  });

  it("names a missing root and a file that is not a folder", async () => {
    expect(await resolveServerFolder("inbox", join(base, "nope"))).toEqual({
      ok: false,
      reason: "root_missing",
    });
    expect(await resolveServerFolder("inbox/lab.pdf", root)).toEqual({
      ok: false,
      reason: "not_a_folder",
    });
    expect(await resolveServerFolder("inbox", null)).toEqual({
      ok: false,
      reason: "root_missing",
    });
  });
});

describe("listServerFolder", () => {
  it("lists accepted files directly in the folder, never through an escaping link", async () => {
    const got = await resolveServerFolder("inbox", root);
    if (!got.ok) throw new Error("unresolved");
    const files = await listServerFolder(got);
    expect(files.map((f) => [f.name, f.role])).toEqual([
      ["Health Connect.zip", "healthConnectExport"],
      ["lab.pdf", "document"],
      ["photo.JPG", "document"],
      ["same.pdf", "document"],
    ]);
  });

  it("holds the cap on the opened file and keys a file by its place", async () => {
    const got = await resolveServerFolder("inbox", root);
    if (!got.ok) throw new Error("unresolved");
    const [, lab] = await listServerFolder(got);
    expect(await readServerFile(lab, 4)).toEqual({ kind: "tooLarge" });
    const read = await readServerFile(lab, 1024);
    expect(read.kind).toBe("bytes");
    expect(serverFileKey(got.root, lab.path)).toMatch(/^[a-f0-9]{32}$/);
  });

  it("does not open a path that is a symlink at read time", async () => {
    const read = await readServerFile(
      { path: join(root, "inbox", "escape.pdf") },
      1024,
    );
    expect(read).toEqual({ kind: "gone" });
    await expect(
      openServerFile(join(root, "inbox", "escape.pdf")),
    ).rejects.toThrow();
  });

  it("reads a file of exactly the cap whole", async () => {
    const path = join(root, "inbox", "exact.bin");
    await writeFile(path, Buffer.alloc(200_000, 7));
    const read = await readServerFile({ path }, 200_000);
    expect(read.kind === "bytes" && read.bytes.byteLength).toBe(200_000);
  });
});
