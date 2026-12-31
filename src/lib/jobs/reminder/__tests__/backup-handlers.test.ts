import { Buffer } from "node:buffer";

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  buildFullBackupPayload: vi.fn(),
  getWorkerPrisma: vi.fn(),
  store: vi.fn(),
}));

// Only the payload builder is stubbed. The REAL streaming writer runs on top
// of it, so this file keeps stubbing and asserting the PAYLOAD — which is what
// it is about — while the framing that turns it into stored bytes is the
// framing the job actually uses. `isDeferredRows` rides along because the
// writer asks it about every section; nothing here defers.
vi.mock("@/lib/export/full-backup-payload", () => ({
  buildFullBackupPayload: mocks.buildFullBackupPayload,
  isDeferredRows: () => false,
}));

// The envelope and the piecewise store are exercised end-to-end in
// `src/lib/export/__tests__/backup-blob.test.ts` and the integration suite;
// here the store stays transparent so the stored bytes can be read back as
// JSON. `mocks.store` receives what would have been stored and decides
// whether the write succeeds.
vi.mock("@/lib/export/store-backup-blob", () => ({
  storeBackupBlob: async (
    _prisma: unknown,
    input: { userId: string; type: string },
    produce: (write: (chunk: string) => Promise<void>) => Promise<void>,
  ) => {
    let out = "";
    await produce(async (chunk) => {
      out += chunk;
    });
    await mocks.store(input, out);
    return { id: "backup-row", bytes: out.length };
  },
}));

vi.mock("@/lib/logging/background", () => ({
  withBackgroundEvent: vi.fn(
    async (_name: string, run: (event: object) => Promise<void>) =>
      run({
        addMeta: vi.fn(),
        addWarning: vi.fn(),
        setBackground: vi.fn(),
        setError: vi.fn(),
      }),
  ),
}));

vi.mock("../shared", () => ({
  getWorkerPrisma: mocks.getWorkerPrisma,
}));

import {
  BackupBlobTooLargeError,
  BackupBusyError,
} from "@/lib/export/backup-blob";

import { handleDataBackup } from "../backup-handlers";

const documentCiphertext = Buffer.from([1, 2, 3, 4]).toString("base64");

function buildPrismaMock(
  users: Array<{ id: string; username: string }> = [
    { id: "user-dr", username: "backup-owner" },
  ],
) {
  return {
    user: { findMany: vi.fn().mockResolvedValue(users) },
    dataBackup: { findMany: vi.fn().mockResolvedValue([]) },
    backupPassAttempt: {
      findMany: vi.fn().mockResolvedValue([]),
      upsert: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      deleteMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
  };
}

describe("handleDataBackup canonical DR payload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getWorkerPrisma.mockReturnValue(buildPrismaMock());
    mocks.store.mockResolvedValue(undefined);
    mocks.buildFullBackupPayload.mockResolvedValue({
      payload: {
        schemaVersion: "1",
        exportedAt: "2026-07-20T00:00:00.000Z",
        userId: "user-dr",
        moodEntries: [
          {
            id: "mood-dr",
            externalId: "mood-external-dr",
            factors: [{ key: "sleep_quality", rating: 5 }],
          },
        ],
        documents: [
          {
            id: "document-dr",
            contentEncrypted: documentCiphertext,
            contentCodec: "binary2",
          },
        ],
      },
      counts: {},
    });
  });

  it("serializes the shared canonical disaster-recovery payload", async () => {
    await handleDataBackup([]);

    const prisma = mocks.getWorkerPrisma.mock.results[0]!.value;
    expect(mocks.buildFullBackupPayload).toHaveBeenCalledWith(
      prisma,
      "user-dr",
      // `deferBulk` is the writer's own ask: it declares the unbounded tables
      // rather than reading them, and pulls their rows through itself.
      expect.objectContaining({
        purpose: "disaster-recovery",
        deferBulk: true,
      }),
    );
    expect(mocks.store).toHaveBeenCalledOnce();
    expect(mocks.store.mock.calls[0]![0]).toEqual({
      userId: "user-dr",
      type: "WEEKLY_AUTO",
      preview: expect.any(Function),
    });
    const encrypted = mocks.store.mock.calls[0]![1] as string;
    const payload = JSON.parse(encrypted) as {
      moodEntries: Array<{
        id: string;
        externalId: string;
        factors: Array<{ key: string; rating: number }>;
      }>;
      documents: Array<{ contentEncrypted: string; contentCodec: string }>;
    };
    expect(payload.moodEntries).toEqual([
      expect.objectContaining({
        id: "mood-dr",
        externalId: "mood-external-dr",
        factors: [{ key: "sleep_quality", rating: 5 }],
      }),
    ]);
    expect(payload.documents).toEqual([
      expect.objectContaining({
        contentEncrypted: documentCiphertext,
        contentCodec: "binary2",
      }),
    ]);
  });
});

/**
 * What the pass says about itself when it protected nobody.
 *
 * The weekly job used to report `ok: true` with `backed: 0` — a completed
 * pg-boss job, an untouched failing-queue panel, and a backups page listing
 * copies from six weeks earlier with perfectly ordinary timestamps. Every
 * surface an operator could look at agreed that a pass which wrote nothing
 * had gone fine.
 */
describe("handleDataBackup outcome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.store.mockResolvedValue(undefined);
    mocks.buildFullBackupPayload.mockResolvedValue({
      payload: { schemaVersion: "1", userId: "user-dr" },
      counts: {},
    });
  });

  it("fails the run when not one account got a copy", async () => {
    mocks.getWorkerPrisma.mockReturnValue(buildPrismaMock());
    mocks.store.mockRejectedValue(new Error("write failed"));

    const outcome = await handleDataBackup([]);

    expect(outcome.ok).toBe(false);
    expect(outcome).toMatchObject({
      ok: false,
      reason: "no account could be backed up",
      did: { backed: 0, total: 1, users_failed: 1, records_oversized: 0 },
    });
  });

  it("counts an oversized record as the reason it could not", async () => {
    mocks.getWorkerPrisma.mockReturnValue(buildPrismaMock());
    mocks.store.mockRejectedValue(new BackupBlobTooLargeError(9_000, 4_096));

    const outcome = await handleDataBackup([]);

    expect(outcome).toMatchObject({
      ok: false,
      did: { backed: 0, users_failed: 1, records_oversized: 1 },
    });
  });

  it("skips an account whose copy is being restored, without failing the pass", async () => {
    // Replacing a copy while a restore reads it would pull the pieces out from
    // under the restore. The account keeps its copy and the next run tries
    // again; that is not a failure of this pass.
    const prisma = buildPrismaMock();
    mocks.getWorkerPrisma.mockReturnValue(prisma);
    mocks.store.mockRejectedValue(new BackupBusyError("backup-row"));

    const outcome = await handleDataBackup([]);

    expect(outcome).toMatchObject({
      ok: true,
      did: { backed: 0, total: 1, users_failed: 0, users_skipped_restoring: 1 },
    });
    // Nor does it read as an attempt that made no copy.
    expect(prisma.backupPassAttempt.deleteMany).toHaveBeenCalledTimes(1);
  });

  it("still passes when one account failed and another was written", async () => {
    // The fan-out rule: a pass is judged on the pass. Failing the queue over
    // one account's record would re-run the whole cohort on every retry, and
    // that account's own copy ages on the backups page either way.
    mocks.getWorkerPrisma.mockReturnValue(
      buildPrismaMock([
        { id: "user-a", username: "a" },
        { id: "user-b", username: "b" },
      ]),
    );
    mocks.store
      .mockRejectedValueOnce(new Error("write failed"))
      .mockResolvedValueOnce(undefined);

    const outcome = await handleDataBackup([]);

    expect(outcome).toMatchObject({
      ok: true,
      did: {
        backed: 1,
        total: 2,
        users_failed: 1,
        items_attempted: 2,
        items_failed: 1,
        partial_failed: true,
      },
    });
  });

  it("passes on an instance with no accounts at all", async () => {
    mocks.getWorkerPrisma.mockReturnValue(buildPrismaMock([]));

    const outcome = await handleDataBackup([]);

    expect(outcome).toMatchObject({ ok: true, did: { backed: 0, total: 0 } });
  });
});

describe("handleDataBackup on a large instance", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.store.mockResolvedValue(undefined);
    // Stated here rather than inherited: without a payload the pass stores
    // nothing, and these cases used to pass only when another block's setup
    // had run first and left its payload behind.
    mocks.buildFullBackupPayload.mockResolvedValue({
      payload: { schemaVersion: "1", userId: "user-dr" },
      counts: {},
    });
  });

  it("backs up the accounts with the oldest copies first and stops on the budget", async () => {
    const prisma = buildPrismaMock([
      { id: "fresh", username: "fresh" },
      { id: "never", username: "never" },
      { id: "stale", username: "stale" },
    ]);
    prisma.dataBackup.findMany.mockResolvedValue([
      { userId: "fresh", createdAt: new Date("2026-09-30T00:00:00Z") },
      { userId: "stale", createdAt: new Date("2026-09-01T00:00:00Z") },
    ]);
    mocks.getWorkerPrisma.mockReturnValue(prisma);
    const controller = new AbortController();
    // Two accounts in, pg-boss gives up on the job.
    mocks.store.mockImplementation(async () => {
      if (mocks.store.mock.calls.length === 2) controller.abort();
    });

    const outcome = await handleDataBackup([
      {
        expireInSeconds: 7200,
        signal: controller.signal,
      } as unknown as Parameters<typeof handleDataBackup>[0][number],
    ]);

    const order = mocks.store.mock.calls.map(
      ([input]) => (input as { userId: string }).userId,
    );
    expect(order).toEqual(["never", "stale"]);
    expect(outcome).toMatchObject({
      ok: true,
      did: { backed: 2, stopped_early: true },
    });
  });

  it("takes an account whose last attempt never came back last, and marks every attempt", async () => {
    const prisma = buildPrismaMock([
      { id: "big", username: "big" },
      { id: "small", username: "small" },
      { id: "other", username: "other" },
    ]);
    // `big` has the oldest copy, so it would lead; its last attempt started
    // and never finished: the process died under it.
    prisma.dataBackup.findMany.mockResolvedValue([
      { userId: "big", createdAt: new Date("2026-08-01T00:00:00Z") },
      { userId: "small", createdAt: new Date("2026-09-01T00:00:00Z") },
      { userId: "other", createdAt: new Date("2026-09-02T00:00:00Z") },
    ]);
    prisma.backupPassAttempt.findMany.mockResolvedValue([
      {
        userId: "big",
        startedAt: new Date("2026-09-28T02:00:00Z"),
        finishedAt: new Date("2026-09-21T02:30:00Z"),
      },
      {
        userId: "small",
        startedAt: new Date("2026-09-21T02:31:00Z"),
        finishedAt: new Date("2026-09-21T02:32:00Z"),
      },
    ]);
    mocks.getWorkerPrisma.mockReturnValue(prisma);

    await handleDataBackup([]);

    const order = mocks.store.mock.calls.map(
      ([input]) => (input as { userId: string }).userId,
    );
    expect(order).toEqual(["small", "other", "big"]);
    expect(prisma.backupPassAttempt.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { pass: "data-backup" } }),
    );
    expect(prisma.backupPassAttempt.upsert).toHaveBeenCalledTimes(3);
    expect(prisma.backupPassAttempt.updateMany).toHaveBeenCalledTimes(3);
  });
});
