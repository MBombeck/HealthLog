/**
 * The folder sources (#1617) against a real Postgres, the real auth resolver,
 * the real routes and the real ingest path. Only the network is replaced:
 * `safeFetch` answers from the in-memory Drive in
 * `src/lib/documents/folders/__tests__/fake-drive.ts`, which verifies the
 * signed assertion and the bearer token the way Google does. The server
 * folder reads a real temp directory.
 *
 *   1. Saving a Drive folder checks it with the key first, stores the key
 *      sealed and never returns it; a browser session alone reaches the routes.
 *   2. A read imports new PDFs and images through the vault's own ingest, with
 *      their origin, skips other files, and downloads nothing it already holds.
 *   3. It survives a token that expires mid-read, a paginated folder and a
 *      429; a folder Google keeps refusing backs off.
 *   4. A file deleted at the source deletes nothing here; a document deleted
 *      here stays deleted; changed content is a new document.
 *   5. A read stops at the per-pass cap and is due again in an hour.
 *   6. A server folder is an administrator's, held inside the root.
 *   7. A Health Connect export goes to its import once per version, whatever
 *      its name; any other archive is remembered and left alone.
 *   8. A backup carries the folder without the key, and a restore onto the
 *      same host keeps the stored key for the same folder.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  rm,
  symlink,
  utimes,
  writeFile as writeFileNow,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { NextRequest } from "next/server";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-document-folders-32-bytes-min-0987654321abcd";

/** A file that has been in its folder for a while. */
async function writeFile(path: string, data: string | Buffer): Promise<void> {
  await writeFileNow(path, data);
  const anHourAgo = new Date(Date.now() - 3_600_000);
  await utimes(path, anHourAgo, anHourAgo);
}

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

const net = vi.hoisted(() => ({
  transport: null as
    null | ((url: string, init: RequestInit) => Promise<Response>),
  calls: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/safe-fetch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/safe-fetch")>();
  return {
    ...actual,
    safeFetch: vi.fn(
      async (
        target: string,
        init: RequestInit,
        opts: Record<string, unknown>,
      ) => {
        net.calls.push(opts);
        if (!net.transport) throw new Error("no fake network");
        return net.transport(String(target), init);
      },
    ),
  };
});

const hc = vi.hoisted(() => ({
  queued: [] as Array<{ bytes: number; sha256: string }>,
}));

vi.mock("@/lib/import/health-connect/queue-staged", async () => {
  const { unlink } = await import("node:fs/promises");
  return {
    queueStagedHealthConnectImport: vi.fn(
      async (input: { filePath: string; bytes: number; sha256: string }) => {
        hc.queued.push({ bytes: input.bytes, sha256: input.sha256 });
        await unlink(input.filePath).catch(() => {});
        return {
          outcome: "queued",
          jobId: `job-${hc.queued.length}`,
          bossJobId: "b",
        };
      },
    ),
  };
});

// One file whose ingest fails for a reason of its own, by name.
const ingestFails = vi.hoisted(() => new Set<string>());
vi.mock("@/lib/documents/ingest", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/documents/ingest")>();
  return {
    ...actual,
    ingestDocument: async (
      input: Parameters<typeof actual.ingestDocument>[0],
    ) => {
      if (ingestFails.has(input.filename ?? ""))
        throw new Error("ingest failed");
      return actual.ingestDocument(input);
    },
  };
});

// No real wait between retries: every queued 429 says `Retry-After: 0`.

import { decrypt } from "@/lib/crypto";
import { emptyRestoreLinks } from "@/lib/export/restore-context";
import {
  createFakeDrive,
  FAKE_FOLDER_ID,
  FAKE_SA_EMAIL,
  makeServiceAccount,
  PDF,
} from "@/lib/documents/folders/__tests__/fake-drive";
import { fakeZip } from "@/lib/documents/folders/__tests__/fake-zip";
import {
  FOLDER_IMPORTS_PER_PASS,
  FOLDER_SOURCE_SELECT,
  readDueFolderSources,
  readFolderSource,
} from "@/lib/documents/folders/read-folder";
import { sealServiceAccountKey } from "@/lib/documents/folders/drive-key";
import {
  buildDocumentFoldersBackupPart,
  restoreDocumentFolders,
} from "@/lib/export/document-folders-backup";

const account = makeServiceAccount();
let drive: ReturnType<typeof createFakeDrive>;

// ── Helpers ────────────────────────────────────────────────────────────────

let userId = "";

async function seedUser(role: "USER" | "ADMIN" = "USER") {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: `owner-${role.toLowerCase()}`,
      email: `owner-${role.toLowerCase()}@example.test`,
      role,
      timezone: "UTC",
      modulePreferencesJson: { inboundDocuments: true },
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 600_000) },
  });
  userId = user.id;
  headerJar.clear();
  cookieJar.set("healthlog_session", session.id);
}

type Params = { params: Promise<{ kind: string }> };
type Handler = (r: NextRequest, c: Params) => Promise<Response>;
const params = (kind: string): Params => ({
  params: Promise.resolve({ kind }),
});

function jsonRequest(url: string, method: string, body?: unknown) {
  const headers: Record<string, string> = {};
  const auth = headerJar.get("authorization");
  if (auth) headers.authorization = auth;
  if (body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(`https://health.example${url}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  } as never);
}

async function status(): Promise<Response> {
  const { GET } = await import("@/app/api/documents/folders/route");
  return (GET as unknown as (r: NextRequest) => Promise<Response>)(
    jsonRequest("/api/documents/folders", "GET"),
  );
}

async function save(kind: string, body: unknown): Promise<Response> {
  const { PUT } = await import("@/app/api/documents/folders/[kind]/route");
  return (PUT as unknown as Handler)(
    jsonRequest(`/api/documents/folders/${kind}`, "PUT", body),
    params(kind),
  );
}

async function remove(kind: string): Promise<Response> {
  const { DELETE } = await import("@/app/api/documents/folders/[kind]/route");
  return (DELETE as unknown as Handler)(
    jsonRequest(`/api/documents/folders/${kind}`, "DELETE"),
    params(kind),
  );
}

async function row(kind = "GOOGLE_DRIVE") {
  return getPrismaClient().documentFolderSource.findUniqueOrThrow({
    where: { userId_kind: { userId, kind } },
    select: {
      ...FOLDER_SOURCE_SELECT,
      lastOutcome: true,
      nextAttemptAt: true,
      lastImportedCount: true,
    },
  });
}

async function read(kind = "GOOGLE_DRIVE") {
  return readFolderSource(await row(kind));
}

async function vault() {
  return getPrismaClient().inboundDocument.findMany({
    where: { userId },
    select: {
      id: true,
      filename: true,
      sourceSystem: true,
      sourceId: true,
      deletedAt: true,
      aiReadDeferred: true,
    },
    orderBy: { createdAt: "asc" },
  });
}

/** A Drive folder stored directly, so a read can run without a save. */
async function storeDrive() {
  await getPrismaClient().documentFolderSource.create({
    data: {
      userId,
      kind: "GOOGLE_DRIVE",
      folderRef: FAKE_FOLDER_ID,
      serviceAccountEmail: FAKE_SA_EMAIL,
      serviceAccountKeyEncrypted: sealServiceAccountKey(account.key),
    },
  });
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(32),
]);

function pdfFile(n: number | string, bytes = PDF(String(n))) {
  return {
    id: `file${String(n).padStart(10, "0")}`,
    name: `report-${n}.pdf`,
    mimeType: "application/pdf",
    bytes,
  };
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  drive = createFakeDrive(account.publicKeyPem);
  net.transport = drive.transport;
  net.calls.length = 0;
  hc.queued.length = 0;
});

// ── 1. Saving ──────────────────────────────────────────────────────────────

describe("saving a Drive folder", () => {
  it("checks the folder with the key, stores the key sealed and never returns it", async () => {
    await seedUser();
    const off = await status();
    expect((await off.json()).data).toEqual({
      driveAvailable: true,
      serverAvailable: false,
      sources: [],
    });

    const res = await save("drive", {
      folder: `https://drive.google.com/drive/folders/${FAKE_FOLDER_ID}?usp=sharing`,
      serviceAccountKey: account.json,
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain("PRIVATE KEY");
    const dto = JSON.parse(text).data;
    expect(dto).toMatchObject({
      kind: "GOOGLE_DRIVE",
      folderRef: FAKE_FOLDER_ID,
      serviceAccountEmail: FAKE_SA_EMAIL,
      hasKey: true,
    });
    // Every call went through safeFetch pinned to a public host.
    expect(net.calls.every((c) => c.requirePublicHost === true)).toBe(true);

    const stored =
      await getPrismaClient().documentFolderSource.findFirstOrThrow({
        where: { userId },
      });
    expect(stored.serviceAccountKeyEncrypted).not.toContain("PRIVATE KEY");
    expect(decrypt(stored.serviceAccountKeyEncrypted!)).toContain(
      FAKE_SA_EMAIL,
    );
    expect(await (await status()).text()).not.toContain("PRIVATE KEY");
  });

  it("refuses a key that is not one, a folder not shared, and stores nothing", async () => {
    await seedUser();
    const bad = await save("drive", {
      folder: FAKE_FOLDER_ID,
      serviceAccountKey: JSON.stringify({ type: "authorized_user" }),
    });
    expect(bad.status).toBe(422);
    expect((await bad.json()).meta.errorCode).toBe(
      "documents.folders.invalid_key",
    );

    drive.state.shared = false;
    const unshared = await save("drive", {
      folder: FAKE_FOLDER_ID,
      serviceAccountKey: account.json,
    });
    expect(unshared.status).toBe(422);
    expect((await unshared.json()).meta.errorCode).toBe(
      "documents.folders.folder_not_found",
    );

    const missing = await save("drive", { folder: FAKE_FOLDER_ID });
    expect((await missing.json()).meta.errorCode).toBe(
      "documents.folders.key_required",
    );
    expect(await getPrismaClient().documentFolderSource.count()).toBe(0);
  });

  it("keeps the stored key on a save without one, and forgets it on removal", async () => {
    await seedUser();
    expect(
      (
        await save("drive", {
          folder: FAKE_FOLDER_ID,
          serviceAccountKey: account.json,
        })
      ).status,
    ).toBe(200);
    const again = await save("drive", {
      folder: FAKE_FOLDER_ID,
      enabled: false,
    });
    expect(again.status).toBe(200);
    expect((await again.json()).data).toMatchObject({
      hasKey: true,
      enabled: false,
    });
    expect((await (await remove("drive")).json()).data).toEqual({
      deleted: true,
    });
    expect(await getPrismaClient().documentFolderSource.count()).toBe(0);
  });

  it("refuses a Bearer caller", async () => {
    await seedUser();
    cookieJar.clear();
    headerJar.set("authorization", "Bearer hlk_" + "0".repeat(64));
    const res = await status();
    expect([401, 403]).toContain(res.status);
  });

  it("refuses a guardian acting for a managed profile", async () => {
    await seedUser("ADMIN");
    const { createManagedProfile } =
      await import("@/lib/managed-profiles/create");
    const { profile } = await createManagedProfile({
      creatorId: userId,
      displayName: "Managed record",
      dateOfBirth: null,
      locale: "en",
      timezone: "UTC",
    });
    const prisma = getPrismaClient();
    await prisma.user.update({
      where: { id: profile.id },
      data: { modulePreferencesJson: { inboundDocuments: true } },
    });
    // A folder stored on the profile before the routes refused a switch.
    userId = profile.id;
    await storeDrive();
    const switched = await prisma.session.update({
      where: { id: cookieJar.get("healthlog_session")! },
      data: { actingAsUserId: profile.id },
    });
    headerJar.set("x-healthlog-record-epoch", String(switched.recordEpoch));
    headerJar.set("x-healthlog-record-scope", profile.id);

    const { POST: readNow } =
      await import("@/app/api/documents/folders/[kind]/read/route");
    for (const res of [
      await status(),
      await save("drive", {
        folder: FAKE_FOLDER_ID,
        serviceAccountKey: account.json,
      }),
      await save("server", { folder: "inbox" }),
      await (readNow as unknown as Handler)(
        jsonRequest("/api/documents/folders/drive/read", "POST"),
        params("drive"),
      ),
      await remove("drive"),
    ]) {
      expect(res.status).toBe(403);
      expect((await res.json()).meta.errorCode).toBe("sharing.not_permitted");
    }
    expect(net.calls).toHaveLength(0);
    expect(await prisma.documentFolderSource.count()).toBe(1);

    // Nor does the scheduled read reach it with the guardian's key.
    drive.state.files = [pdfFile(1)];
    const { readDueFolderSources } =
      await import("@/lib/documents/folders/read-folder");
    expect((await readDueFolderSources()).imported).toBe(0);
    expect(drive.state.requests).toHaveLength(0);

    // The integrations list follows the routes: the stored folder is neither
    // offered nor shown as set up while acting for the profile.
    const { GET: overview } =
      await import("@/app/api/integrations/overview/route");
    const res = await (overview as unknown as () => Promise<Response>)();
    expect(res.status).toBe(200);
    const items = (await res.json()).data.items as Array<{ key: string }>;
    expect(items.find((item) => item.key === "document-sources")).toMatchObject(
      { offered: false, setUp: false },
    );
  });
});

// ── 2. Reading ─────────────────────────────────────────────────────────────

describe("reading a Drive folder", () => {
  it("imports new PDFs and images with their origin and skips everything else", async () => {
    await seedUser();
    await storeDrive();
    drive.state.files = [
      pdfFile(1),
      {
        id: "imageAAAAAAAAA",
        name: "scan.png",
        mimeType: "image/png",
        bytes: PNG,
      },
      {
        id: "docxAAAAAAAAAA",
        name: "notes.docx",
        mimeType: "application/msword",
        bytes: PDF("x"),
      },
      // A Google Doc: no bytes to read, no checksum.
      {
        id: "gdocAAAAAAAAAA",
        name: "letter.pdf",
        mimeType: "application/vnd.google-apps.document",
        bytes: PDF("g"),
        md5Checksum: null,
      },
    ];
    expect(await read()).toMatchObject({ outcome: "ok", imported: 2 });
    const docs = await vault();
    expect(docs.map((d) => [d.filename, d.sourceSystem])).toEqual([
      ["report-1.pdf", "GOOGLE_DRIVE"],
      ["scan.png", "GOOGLE_DRIVE"],
    ]);
    expect(docs.every((d) => d.aiReadDeferred)).toBe(true);
    expect(drive.downloads()).toBe(2);

    // Nothing new: nothing downloaded.
    expect(await read()).toMatchObject({ outcome: "ok", imported: 0 });
    expect(drive.downloads()).toBe(2);
    const stamped = await row();
    expect(stamped.lastOutcome).toBe("ok");
    expect(stamped.nextAttemptAt.getTime() - Date.now()).toBeGreaterThan(
      5.9 * 3600_000,
    );
  });

  it("survives a token that expires mid-read, pagination and a 429", async () => {
    await seedUser();
    await storeDrive();
    drive.state.pageSize = 2;
    drive.state.files = [1, 2, 3, 4, 5].map((n) => pdfFile(n));
    drive.state.failNext = [{ status: 429, retryAfter: "0" }];
    const original = drive.transport;
    let listed = 0;
    net.transport = async (url, init) => {
      const res = await original(url, init);
      if (url.includes("/drive/v3/files?") && ++listed === 1)
        drive.expireTokens();
      return res;
    };
    expect(await read()).toMatchObject({ outcome: "ok", imported: 5 });
    expect(drive.state.tokensIssued).toBeGreaterThanOrEqual(2);
  });

  it("backs off when Google keeps answering 429", async () => {
    await seedUser();
    await storeDrive();
    drive.state.failNext = Array.from({ length: 4 }, () => ({
      status: 429,
      retryAfter: "0",
    }));
    expect(await read()).toMatchObject({
      outcome: "rate_limited",
      imported: 0,
    });
    const stamped = await row();
    expect(stamped.consecutiveFailures).toBe(1);
    const wait = stamped.nextAttemptAt.getTime() - Date.now();
    expect(wait).toBeGreaterThan(25 * 60_000);
    expect(wait).toBeLessThan(35 * 60_000);
  });

  it("names a key that is gone after a restore", async () => {
    await seedUser();
    await getPrismaClient().documentFolderSource.create({
      data: { userId, kind: "GOOGLE_DRIVE", folderRef: FAKE_FOLDER_ID },
    });
    expect(await read()).toMatchObject({ outcome: "key_missing", imported: 0 });
    expect(drive.state.requests).toHaveLength(0);
  });
});

// ── 4. Deletions and changes ───────────────────────────────────────────────

describe("one file Drive will not hand out", () => {
  it.each([
    ["downloads switched off", 403, "cannotDownloadFile"],
    ["flagged by Google", 403, "cannotDownloadAbusiveFile"],
    ["deleted after the listing", 404, "notFound"],
  ])(
    "does not hold back the files behind it: %s",
    async (_label, status, reason) => {
      await seedUser();
      await storeDrive();
      drive.state.files = [pdfFile(1), pdfFile(2)];
      drive.state.refusedDownloads.set(pdfFile(1).id, { status, reason });
      expect(await read()).toEqual({
        outcome: "some_failed",
        imported: 1,
        filesFailed: 1,
      });
      // Handed out later, it comes in.
      drive.state.refusedDownloads.clear();
      expect(await read()).toMatchObject({ outcome: "ok", imported: 1 });
      expect(await vault()).toHaveLength(2);
    },
  );
});

describe("a change while a read runs", () => {
  it("leaves the folder due when it was changed or asked for again meanwhile", async () => {
    await seedUser();
    await storeDrive();
    const running = await row();
    const asked = new Date(Date.now() + 1000);
    await getPrismaClient().documentFolderSource.updateMany({
      where: { userId },
      data: { folderRef: "1AnotherFolder0123456789", nextAttemptAt: asked },
    });
    expect(await readFolderSource(running)).toMatchObject({ outcome: "ok" });
    expect(await row()).toMatchObject({
      nextAttemptAt: asked,
      lastOutcome: null,
    });
  });

  it("ends quietly when the folder was removed meanwhile", async () => {
    await seedUser();
    await storeDrive();
    const running = await row();
    await remove("drive");
    expect(await readFolderSource(running)).toMatchObject({ outcome: "ok" });
  });
});

describe("deletions and changes", () => {
  it("keeps a document whose file was deleted at the source", async () => {
    await seedUser();
    await storeDrive();
    drive.state.files = [pdfFile(1), pdfFile(2)];
    await read();
    drive.state.files = [pdfFile(2)];
    expect(await read()).toMatchObject({ outcome: "ok", imported: 0 });
    expect((await vault()).filter((d) => !d.deletedAt)).toHaveLength(2);
  });

  it("does not bring back a document deleted here, and imports changed content as new", async () => {
    await seedUser();
    await storeDrive();
    drive.state.files = [pdfFile(1)];
    await read();
    const [doc] = await vault();
    await getPrismaClient().inboundDocument.update({
      where: { id: doc.id },
      data: { deletedAt: new Date() },
    });
    expect(await read()).toMatchObject({ outcome: "ok", imported: 0 });
    expect(drive.downloads()).toBe(1);

    // The same file id with new content is a new document.
    drive.state.files = [pdfFile(1, PDF("1, revised"))];
    expect(await read()).toMatchObject({ outcome: "ok", imported: 1 });
    expect((await vault()).filter((d) => !d.deletedAt)).toHaveLength(1);
  });

  it("answers a copy of a stored file with the stored document", async () => {
    await seedUser();
    await storeDrive();
    drive.state.files = [pdfFile(1), { ...pdfFile(9), bytes: PDF("1") }];
    expect(await read()).toMatchObject({ outcome: "ok", imported: 1 });
    expect(await vault()).toHaveLength(1);
  });
});

// ── 5. Limits ──────────────────────────────────────────────────────────────

describe("limits", () => {
  it("stops at the per-read cap and is due again in an hour", async () => {
    await seedUser();
    await storeDrive();
    drive.state.files = Array.from(
      { length: FOLDER_IMPORTS_PER_PASS + 3 },
      (_, i) => pdfFile(i),
    );
    // One file that cannot be stored takes neither the rest nor the hour.
    ingestFails.add(drive.state.files[0].name);
    expect(await read()).toEqual({
      outcome: "more_pending",
      imported: FOLDER_IMPORTS_PER_PASS,
      filesFailed: 1,
    });
    ingestFails.clear();
    const wait = (await row()).nextAttemptAt.getTime() - Date.now();
    expect(wait).toBeLessThan(61 * 60_000);
    expect(await read()).toMatchObject({ outcome: "ok", imported: 3 });
  });
});

// ── 6. The server folder ───────────────────────────────────────────────────

describe("a folder on this server", () => {
  let base = "";
  beforeAll(async () => {
    base = await mkdtemp(join(tmpdir(), "healthlog-folders-it-"));
    await mkdir(join(base, "root", "inbox"), { recursive: true });
    await mkdir(join(base, "elsewhere"), { recursive: true });
    await writeFile(join(base, "root", "inbox", "lab.pdf"), PDF("lab"));
    await writeFile(
      join(base, "root", "inbox", "Health Connect (1).zip"),
      fakeZip("server export"),
    );
    await writeFile(join(base, "elsewhere", "secret.pdf"), PDF("secret"));
    await symlink(
      join(base, "elsewhere", "secret.pdf"),
      join(base, "root", "inbox", "link.pdf"),
    );
    await symlink(join(base, "elsewhere"), join(base, "root", "away"));
  });
  afterAll(async () => {
    await rm(base, { recursive: true, force: true });
  });
  beforeEach(() => {
    process.env.DOCUMENT_FOLDER_ROOT = join(base, "root");
  });
  afterEach(() => {
    delete process.env.DOCUMENT_FOLDER_ROOT;
  });

  it("is an administrator's only", async () => {
    await seedUser("USER");
    expect((await (await status()).json()).data.serverAvailable).toBe(false);
    const res = await save("server", { folder: "inbox" });
    expect(res.status).toBe(403);
    expect((await res.json()).meta.errorCode).toBe(
      "documents.folders.adminOnly",
    );
  });

  it("is held inside the root and reads only what lies inside it", async () => {
    await seedUser("ADMIN");
    expect((await (await status()).json()).data.serverAvailable).toBe(true);
    const climb = await save("server", { folder: "../elsewhere" });
    expect((await climb.json()).meta.errorCode).toBe(
      "documents.folders.invalid_folder",
    );
    const away = await save("server", { folder: "away" });
    expect((await away.json()).meta.errorCode).toBe(
      "documents.folders.folder_not_found",
    );
    expect((await save("server", { folder: "inbox" })).status).toBe(200);

    // The document and the export.
    expect(await read("SERVER_FOLDER")).toMatchObject({
      outcome: "ok",
      imported: 2,
    });
    const docs = await vault();
    expect(docs.map((d) => [d.filename, d.sourceSystem])).toEqual([
      ["lab.pdf", "SERVER_FOLDER"],
    ]);
    // The export went to the Health Connect import, once per version.
    expect(hc.queued).toHaveLength(1);
    expect(await read("SERVER_FOLDER")).toMatchObject({
      outcome: "ok",
      imported: 0,
    });
    expect(hc.queued).toHaveLength(1);
  });

  it("reaches a new file after a hundred known ones, and never reopens a refused one", async () => {
    await seedUser("ADMIN");
    const many = join(base, "root", "many");
    await mkdir(many, { recursive: true });
    for (let i = 0; i < 100; i++) {
      await writeFile(
        join(many, `a${String(i).padStart(3, "0")}.pdf`),
        PDF(`known ${i}`),
      );
    }
    await writeFile(join(many, "b-refused.pdf"), "not a document at all");
    expect((await save("server", { folder: "many" })).status).toBe(200);
    // Four passes of 25 bring the hundred in; the hourly allowance is spent.
    let stored = 0;
    for (let pass = 0; pass < 6 && stored < 100; pass++) {
      stored += (await read("SERVER_FOLDER")).imported;
    }
    expect(stored).toBe(100);

    // An hour later: the allowance is fresh, the hundred are still known.
    await getPrismaClient()
      .$executeRaw`DELETE FROM rate_limits WHERE key LIKE 'documents-folder:%'`;
    await writeFile(join(many, "z-new.pdf"), PDF("the new one"));
    expect(await read("SERVER_FOLDER")).toMatchObject({
      outcome: "ok",
      imported: 1,
    });
    expect((await vault()).map((d) => d.filename)).toContain("z-new.pdf");
    // Known and refused files are skipped on their key, with no new rows.
    const keys = () => getPrismaClient().documentImportKey.count();
    const before = await keys();
    expect(await read("SERVER_FOLDER")).toMatchObject({
      outcome: "ok",
      imported: 0,
    });
    expect(await keys()).toBe(before);
  }, 240_000);

  it("leaves a file that is still arriving to the next read", async () => {
    await seedUser("ADMIN");
    const dir = join(base, "root", "arriving");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "a.pdf"), PDF("whole"));
    await writeFileNow(join(dir, "b.pdf"), PDF("half"));
    expect((await save("server", { folder: "arriving" })).status).toBe(200);
    expect(await read("SERVER_FOLDER")).toMatchObject({
      outcome: "more_pending",
      imported: 1,
    });

    await writeFile(join(dir, "b.pdf"), PDF("half and the rest"));
    expect(await read("SERVER_FOLDER")).toMatchObject({
      outcome: "ok",
      imported: 1,
    });
    expect((await vault()).map((d) => d.filename).sort()).toEqual([
      "a.pdf",
      "b.pdf",
    ]);
  });

  it("takes a first save from two devices at once", async () => {
    await seedUser("ADMIN");
    const saves = await Promise.all(
      [1, 2, 3, 4].map(() => save("server", { folder: "inbox" })),
    );
    expect(saves.map((res) => res.status)).toEqual([200, 200, 200, 200]);
    expect(await getPrismaClient().documentFolderSource.count()).toBe(1);
  });

  it("stores the files behind one that fails and tries that one again, without calling the folder unavailable", async () => {
    await seedUser("ADMIN");
    const dir = join(base, "root", "one-bad");
    await mkdir(dir, { recursive: true });
    for (const name of ["a", "b", "c"]) {
      await writeFile(join(dir, `${name}.pdf`), PDF(`one-bad ${name}`));
    }
    expect((await save("server", { folder: "one-bad" })).status).toBe(200);
    ingestFails.add("b.pdf");
    expect(await read("SERVER_FOLDER")).toEqual({
      outcome: "some_failed",
      imported: 2,
      filesFailed: 1,
    });
    expect((await vault()).map((d) => d.filename).sort()).toEqual([
      "a.pdf",
      "c.pdf",
    ]);
    expect(
      await getPrismaClient().documentFolderSource.findFirstOrThrow({
        where: { userId, kind: "SERVER_FOLDER" },
      }),
    ).toMatchObject({
      lastOutcome: "some_failed",
      lastImportedCount: 2,
      consecutiveFailures: 0,
    });
    // The scheduled pass lists the file it went past.
    await getPrismaClient().documentFolderSource.updateMany({
      where: { userId },
      data: { nextAttemptAt: new Date(0) },
    });
    const pass = await readDueFolderSources();
    expect(pass.counts).toEqual({ some_failed: 1 });
    expect(pass.tally.failed).toBe(1);
    ingestFails.clear();
    expect(await read("SERVER_FOLDER")).toMatchObject({
      outcome: "ok",
      imported: 1,
    });
  });

  // As root every folder opens, so the case only exists for a normal user.
  it.skipIf(process.getuid?.() === 0)(
    "refuses a folder it may not open when it is chosen, and records one that is closed later",
    async () => {
      await seedUser("ADMIN");
      const dir = join(base, "root", "closed");
      await mkdir(dir, { recursive: true });
      expect((await save("server", { folder: "closed" })).status).toBe(200);
      await chmod(dir, 0o000);
      try {
        expect(await read("SERVER_FOLDER")).toMatchObject({
          outcome: "root_missing",
        });
        const again = await save("server", { folder: "closed" });
        expect((await again.json()).meta.errorCode).toBe(
          "documents.folders.root_missing",
        );
      } finally {
        await chmod(dir, 0o755);
      }
    },
  );

  it("is off without the root", async () => {
    await seedUser("ADMIN");
    delete process.env.DOCUMENT_FOLDER_ROOT;
    const res = await save("server", { folder: "inbox" });
    expect(res.status).toBe(404);
  });
});

// ── 7. Health Connect export in Drive ─────────────────────────────────────

describe("a Health Connect export in a Drive folder", () => {
  it("goes to the Health Connect import, again only when it changed", async () => {
    await seedUser();
    await storeDrive();
    const exportFile = {
      id: "exportAAAAAAAA",
      name: "Health Connect 2026-03-01.zip",
      mimeType: "application/zip",
      bytes: fakeZip("export v1"),
      modifiedTime: "2026-03-01T04:00:00.000Z",
    };
    drive.state.files = [exportFile];
    expect(await read()).toMatchObject({ outcome: "ok", imported: 1 });
    expect(hc.queued).toHaveLength(1);
    expect(await row()).toMatchObject({
      lastOutcome: "ok",
      lastImportedCount: 1,
    });
    await read();
    expect(hc.queued).toHaveLength(1);
    drive.state.files = [
      {
        ...exportFile,
        bytes: fakeZip("export v2"),
        modifiedTime: "2026-03-02T04:00:00.000Z",
      },
    ];
    await read();
    expect(hc.queued).toHaveLength(2);
    expect(await vault()).toHaveLength(0);
  });

  it("remembers any other archive and opens it once", async () => {
    await seedUser();
    await storeDrive();
    drive.state.files = [
      {
        id: "holidayAAAAAAA",
        name: "Health Connect.zip",
        mimeType: "application/zip",
        bytes: fakeZip("photos", { member: "beach.jpg" }),
        modifiedTime: "2026-03-01T04:00:00.000Z",
      },
    ];
    for (let pass = 0; pass < 2; pass++) {
      expect(await read()).toEqual({
        outcome: "ok",
        imported: 0,
        filesFailed: 0,
      });
      expect(drive.downloads()).toBe(1);
    }
    expect(hc.queued).toHaveLength(0);
    expect(await getPrismaClient().documentImportKey.count()).toBe(1);
  });
});

// ── 8. Backup ──────────────────────────────────────────────────────────────

describe("backup", () => {
  it("carries the folder without the key, and keeps a stored key for the same folder", async () => {
    await seedUser();
    await storeDrive();
    const prisma = getPrismaClient();
    const part = await buildDocumentFoldersBackupPart({
      prisma,
      userId,
      purpose: "disaster-recovery",
    } as never);
    const text = JSON.stringify(part.section);
    expect(text).not.toContain("PRIVATE KEY");
    expect(text).not.toContain("serviceAccountKey");
    const section = part.section as {
      documentFolderSources: Array<Record<string, unknown>>;
    };

    const restoreInto = async () =>
      prisma.$transaction(async (tx) => {
        const cleared = {} as Record<string, number>;
        await restoreDocumentFolders({
          tx,
          ownerId: userId,
          payload: section,
          cleared,
          links: emptyRestoreLinks(),
        } as never);
      });

    // Same host, same folder: the key stays.
    await restoreInto();
    expect((await row()).serviceAccountKeyEncrypted).not.toBeNull();

    // Another host (no stored key): the folder comes back without one.
    await prisma.documentFolderSource.deleteMany({ where: { userId } });
    await restoreInto();
    const restored = await row();
    expect(restored.folderRef).toBe(FAKE_FOLDER_ID);
    expect(restored.serviceAccountKeyEncrypted).toBeNull();
  });
});
