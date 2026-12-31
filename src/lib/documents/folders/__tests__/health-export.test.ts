/**
 * A Health Connect export in a connected folder (#1617), Drive and server
 * alike: found by what the archive holds whatever it is called, only the
 * newest one taken, and any other archive left alone for good. Drive is the
 * in-memory one, the server folder a real temp directory; the database is a
 * few arrays, and the import's queue records what it was handed.
 * `tests/integration/document-folders.test.ts` runs the same read against
 * Postgres.
 */
import { createHash } from "node:crypto";
import {
  mkdtemp,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

const db = vi.hoisted(() => ({
  ledger: new Set<string>(),
  stamped: null as null | Record<string, unknown>,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: async () => ({ role: "ADMIN" }) },
    inboundDocument: { findMany: async () => [], findFirst: async () => null },
    documentSourceAlias: {
      findMany: async () => [],
      findFirst: async () => null,
    },
    documentImportKey: {
      findMany: async ({ where }: { where: { sourceId: { in: string[] } } }) =>
        where.sourceId.in
          .filter((id) => db.ledger.has(id))
          .map((sourceId) => ({ sourceId })),
      findFirst: async () => null,
      createMany: async ({ data }: { data: Array<{ sourceId: string }> }) => {
        for (const row of data) db.ledger.add(row.sourceId);
        return { count: data.length };
      },
    },
    documentFolderSource: {
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        db.stamped = data;
        return { count: 1 };
      },
    },
  },
}));
vi.mock("@/lib/modules/gate", () => ({ isModuleEnabled: async () => true }));
vi.mock("@/lib/documents/upload-policy", () => ({
  resolveDocumentLimits: async () => ({
    maxFileBytes: 1_000_000,
    quotaBytes: 1_000_000,
  }),
}));
vi.mock("@/lib/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true }),
}));
const vault = vi.hoisted(() => ({ full: false }));
vi.mock("@/lib/documents/ingest", () => ({
  ingestDocument: async () => ({
    kind: vault.full ? "quotaExceeded" : "stored",
  }),
}));

const queue = vi.hoisted(() => ({
  answer: "queued",
  taken: [] as string[],
}));
vi.mock("@/lib/import/health-connect/queue-staged", () => ({
  queueStagedHealthConnectImport: async (input: { filePath: string }) => {
    const bytes = await readFile(input.filePath);
    await rm(input.filePath, { force: true });
    if (queue.answer === "queued") queue.taken.push(sha(bytes));
    return { outcome: queue.answer, jobId: "job", bossJobId: "boss" };
  },
}));

import { sealServiceAccountKey } from "../drive-key";
import {
  readFolderSource,
  SERVER_FILE_SETTLE_MS,
  type FolderSourceRow,
} from "../read-folder";
import type { DocumentFolderKind } from "../types";
import {
  createFakeDrive,
  FAKE_FOLDER_ID,
  makeServiceAccount,
} from "./fake-drive";
import { fakeZip } from "./fake-zip";

const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const HOUR = 3_600_000;
const account = makeServiceAccount();

/** One folder, whichever kind: put files in, read it, count the bytes read. */
interface Folder {
  /** `hoursAgo` is when the content last changed. */
  put(name: string, bytes: Buffer, hoursAgo: number): Promise<void>;
  remove(name: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  read(): ReturnType<typeof readFolderSource>;
  close(): Promise<void>;
}

function row(kind: DocumentFolderKind, folderRef: string): FolderSourceRow {
  return {
    id: "source",
    userId: "user",
    kind,
    folderRef,
    serviceAccountKeyEncrypted:
      kind === "GOOGLE_DRIVE" ? sealServiceAccountKey(account.key) : null,
    lastExportChecksum:
      (db.stamped?.lastExportChecksum as string | undefined) ?? null,
    consecutiveFailures: 0,
    nextAttemptAt: new Date(0),
  };
}

let drive: ReturnType<typeof createFakeDrive>;

async function driveFolder(): Promise<Folder> {
  let ids = 0;
  drive = createFakeDrive(account.publicKeyPem);
  const files = drive.state.files;
  const at = (name: string) => files.findIndex((f) => f.name === name);
  return {
    async put(name, bytes, hoursAgo) {
      const held = files[at(name)];
      const file = {
        // Written over, a Drive file keeps its id.
        id: held?.id ?? `archive${String(++ids).padStart(8, "0")}`,
        name,
        mimeType: "application/zip",
        bytes,
        modifiedTime: new Date(Date.now() - hoursAgo * HOUR).toISOString(),
      };
      if (held) files[at(name)] = file;
      else files.push(file);
    },
    async remove(name) {
      files.splice(at(name), 1);
    },
    async rename(from, to) {
      files[at(from)] = { ...files[at(from)], name: to };
    },
    read: () =>
      readFolderSource(row("GOOGLE_DRIVE", FAKE_FOLDER_ID), {
        drive: { transport: drive.transport, sleep: async () => {} },
      }),
    async close() {},
  };
}

async function serverFolder(): Promise<Folder> {
  const root = await mkdtemp(join(tmpdir(), "healthlog-export-test-"));
  return {
    async put(name, bytes, hoursAgo) {
      const then = new Date(Date.now() - hoursAgo * HOUR);
      await writeFile(join(root, name), bytes);
      await utimes(join(root, name), then, then);
    },
    remove: (name) => rm(join(root, name)),
    rename: (from, to) => rename(join(root, from), join(root, to)),
    read: () =>
      readFolderSource(row("SERVER_FOLDER", ""), { serverRoot: root }),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

beforeEach(() => {
  db.ledger.clear();
  db.stamped = null;
  queue.answer = "queued";
  queue.taken.length = 0;
  vault.full = false;
});

describe.each([
  ["Google Drive", driveFolder],
  ["server", serverFolder],
])("a Health Connect export in a %s folder", (_label, open) => {
  let folder: Folder;
  beforeEach(async () => {
    folder = await open();
  });
  afterEach(() => folder.close());

  it.each([
    "Health Connect.zip",
    "health connect.ZIP",
    "Health Connect (1).zip",
    "Health Connect 2026-12-31.zip",
    "Połączenie zdrowotne.zip",
    "backup.zip",
  ])("is found as %s, and the read says so", async (name) => {
    const bytes = fakeZip("export");
    await folder.put(name, bytes, 2);
    expect(await folder.read()).toEqual({
      outcome: "ok",
      imported: 1,
      filesFailed: 0,
    });
    expect(db.stamped).toMatchObject({
      lastOutcome: "ok",
      lastImportedCount: 1,
    });
    expect(queue.taken).toEqual([sha(bytes)]);
  });

  it("is imported once, again when it is written over, and not for a new name", async () => {
    await folder.put("Export.zip", fakeZip("one"), 5);
    await folder.read();
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 0 });
    expect(queue.taken).toHaveLength(1);

    const second = fakeZip("two");
    await folder.put("Export.zip", second, 2);
    expect(await folder.read()).toMatchObject({ imported: 1 });
    await folder.rename("Export.zip", "Renamed.zip");
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 0 });
    expect(queue.taken).toEqual([expect.any(String), sha(second)]);
  });

  it("of several takes the one that changed last, wherever it is listed", async () => {
    const newest = fakeZip("newest");
    await folder.put("b.zip", fakeZip("oldest"), 72);
    await folder.put("a.zip", newest, 2);
    await folder.put("c.zip", fakeZip("older"), 48);
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 1 });
    expect(queue.taken).toEqual([sha(newest)]);
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 0 });
  });

  it("never goes back to an older one once the newest left the folder", async () => {
    await folder.put("old.zip", fakeZip("old"), 48);
    await folder.put("new.zip", fakeZip("new"), 24);
    await folder.read();
    await folder.remove("new.zip");
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 0 });
    expect(queue.taken).toHaveLength(1);

    await folder.put("next.zip", fakeZip("next"), 2);
    expect(await folder.read()).toMatchObject({ imported: 1 });
  });

  it("leaves any other archive alone, without a word and without reading it twice", async () => {
    await folder.put(
      "Health Connect.zip",
      fakeZip("x", { member: "photo.raw" }),
      1,
    );
    await folder.put("not-a-zip.zip", Buffer.alloc(500, 1), 1);
    await folder.put("empty.zip", Buffer.alloc(0), 1);
    expect(await folder.read()).toEqual({
      outcome: "ok",
      imported: 0,
      filesFailed: 0,
    });
    expect(queue.taken).toHaveLength(0);
    expect(db.ledger.size).toBe(2);

    // An older export behind them is still found.
    await folder.put("export.zip", fakeZip("export"), 20);
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 1 });
  });

  it("looks into at most 25 unknown archives a read and goes on in an hour", async () => {
    for (let i = 0; i < 26; i++) {
      await folder.put(`${i}.zip`, fakeZip(`${i}`, { member: "a.txt" }), 1);
    }
    await folder.put("export.zip", fakeZip("export"), 20);
    expect(await folder.read()).toMatchObject({
      outcome: "more_pending",
      imported: 0,
    });
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 1 });
  });

  it.each(["busy", "no_worker", "not_queued"])(
    "does not say there is nothing new when the import answers %s",
    async (answer) => {
      await folder.put("export.zip", fakeZip("export"), 2);
      queue.answer = answer;
      expect(await folder.read()).toMatchObject({
        outcome: "more_pending",
        imported: 0,
      });
      queue.answer = "queued";
      expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 1 });
    },
  );

  it("is not held back by a full document store", async () => {
    await folder.put("a.pdf", Buffer.from("%PDF-1.7"), 5);
    await folder.put("export.zip", fakeZip("export"), 2);
    vault.full = true;
    expect(await folder.read()).toMatchObject({
      outcome: "quota_exceeded",
      imported: 1,
    });
  });
});

describe("Google Drive alone", () => {
  it("reads only the end of an archive to tell what it is", async () => {
    const folder = await driveFolder();
    await folder.put(
      "holiday.zip",
      fakeZip("x", { member: "a.jpg", padding: 3_000_000 }),
      1,
    );
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 0 });
    expect(drive.downloads()).toBe(1);
    expect(drive.state.bytesServed).toBeLessThan(70_000);
    await folder.read();
    expect(drive.downloads()).toBe(1);
  });

  it("knows an archive by its type when the name lost its ending", async () => {
    const folder = await driveFolder();
    await folder.put("Health Connect", fakeZip("export"), 1);
    expect(await folder.read()).toMatchObject({ outcome: "ok", imported: 1 });
  });

  it("goes on past an archive Drive will not hand out", async () => {
    const folder = await driveFolder();
    await folder.put("locked.zip", fakeZip("locked"), 1);
    await folder.put("export.zip", fakeZip("export"), 2);
    drive.state.refusedDownloads.set(drive.state.files[0].id, {
      status: 403,
      reason: "cannotDownloadFile",
    });
    expect(await folder.read()).toEqual({
      outcome: "some_failed",
      imported: 1,
      filesFailed: 1,
    });
  });
});

describe("the server folder alone", () => {
  it("leaves an export that is still arriving to the next read", async () => {
    const folder = await serverFolder();
    try {
      await folder.put("export.zip", fakeZip("export"), 0);
      expect(await folder.read()).toMatchObject({
        outcome: "more_pending",
        imported: 0,
      });
      await folder.put(
        "export.zip",
        fakeZip("export"),
        (2 * SERVER_FILE_SETTLE_MS) / HOUR,
      );
      expect(await folder.read()).toMatchObject({ imported: 1 });
    } finally {
      await folder.close();
    }
  });
});
