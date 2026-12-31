/**
 * A restore whose end nobody heard, against a real Postgres.
 *
 * A database that commits and loses its connection before it answers looks to
 * the worker like a restore that failed. The worker used to drop the copy of
 * the state before and to report that nothing was changed: the data was
 * replaced, and the only way back was gone. The same lines dropped the copy
 * when a worker that had been taken for gone came back late, although by then
 * the copy belonged to the start that had replaced it.
 *
 * The commit is cut for real. With a standby named that does not exist, a
 * transaction that asks for it has committed on disk and waits for the
 * standby; a backend ended while it waits closes its connection without an
 * answer, and the commit stays.
 */
import type { PgBoss } from "pg-boss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RESTORE_STEPS, type RestoreStep } from "@/lib/export/backup-domains";
import type { RestoreContext } from "@/lib/export/restore-context";
import { restoreBackup } from "@/lib/export/restore-backup";
import {
  STORED_BACKUP_SELECT,
  storedBackupIdentity,
} from "@/lib/export/stored-backup";
import { processDueAccountDeletions } from "@/lib/jobs/account-deletion-purge";
import {
  backupDigest,
  runBackupRestoreJob,
  sweepInterruptedRestores,
} from "@/lib/jobs/backup-restore";
import { handleDataBackup } from "@/lib/jobs/reminder/backup-handlers";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

/** The job's row cannot be read while this is set. */
const database = vi.hoisted(() => ({ away: false }));
vi.mock("@/lib/jobs/backup-restore-claim", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/jobs/backup-restore-claim")>();
  return {
    claimOfRestoreStart: (
      ...args: Parameters<typeof actual.claimOfRestoreStart>
    ): ReturnType<typeof actual.claimOfRestoreStart> => {
      const claim = actual.claimOfRestoreStart(...args);
      return async (tx) => {
        if (database.away) throw new Error("Can't reach database server");
        return claim(tx);
      };
    },
  };
});

/** Runs once, right after a copy of the present state was written. */
const writer = vi.hoisted(() => ({
  after: null as (() => Promise<void>) | null,
}));
vi.mock("@/lib/export/account-copy", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/export/account-copy")>();
  return {
    writeAccountCopy: async (
      ...args: Parameters<typeof actual.writeAccountCopy>
    ): ReturnType<typeof actual.writeAccountCopy> => {
      const written = await actual.writeAccountCopy(...args);
      const { after } = writer;
      writer.after = null;
      await after?.();
      return written;
    },
  };
});

const SUNDAY = 80;
const TODAY = 75;

const steps = RESTORE_STEPS as RestoreStep[];
const added: RestoreStep[] = [];

/** One more step, the last of the restore's transaction. */
function lastStep(run: (ctx: RestoreContext) => Promise<void>) {
  const step = { name: "test: the last step", run } as RestoreStep;
  added.push(step);
  steps.push(step);
}

const db = () => getPrismaClient();
const reload = () => db().$executeRawUnsafe("SELECT pg_reload_conf()");

beforeEach(async () => {
  database.away = false;
  writer.after = null;
  await truncateAllTables(db());
});

afterEach(async () => {
  for (const step of added.splice(0)) steps.splice(steps.indexOf(step), 1);
  await db().$executeRawUnsafe("ALTER SYSTEM RESET synchronous_standby_names");
  await reload();
  await db().$executeRawUnsafe(
    "DROP TRIGGER IF EXISTS test_slow_commit ON backup_restore_jobs",
  );
  await db().$executeRawUnsafe("DROP FUNCTION IF EXISTS test_slow_commit()");
});

async function weigh(userId: string, value: number) {
  await db().measurement.create({
    data: {
      userId,
      type: "WEIGHT",
      value,
      unit: "kg",
      measuredAt: new Date(`2026-07-${100 - value}T07:00:00.000Z`),
      source: "MANUAL",
    },
  });
}

const weights = async (userId: string) =>
  (await db().measurement.findMany({ where: { userId } })).map((m) => m.value);

const undoCopies = (userId: string) =>
  db().dataBackup.findMany({
    where: { userId, type: { startsWith: "PRE_RESTORE_" } },
    select: { ...STORED_BACKUP_SELECT, type: true },
  });

/** Sunday's copy, today's reading, and a restore of Sunday that is queued. */
async function queuedRestore() {
  const user = await makeUser();
  await weigh(user.id, SUNDAY);
  await handleDataBackup([
    { id: "job", name: "data-backup", data: null } as never,
  ]);
  await db().measurement.deleteMany({ where: { userId: user.id } });
  await weigh(user.id, TODAY);
  const sunday = await db().dataBackup.findFirstOrThrow({
    where: { userId: user.id },
    select: STORED_BACKUP_SELECT,
  });
  const job = await db().backupRestoreJob.create({
    data: {
      userId: user.id,
      actorUserId: user.id,
      backupId: sunday.id,
      backupDigest: backupDigest(storedBackupIdentity(sunday)),
      restoreInstanceSettings: false,
      status: "queued",
    },
  });
  return { user, sunday, job };
}

const jobRow = (id: string) =>
  db().backupRestoreJob.findUniqueOrThrow({ where: { id } });

/** End the backend that waits on `event`, once there is one. */
async function endBackendWaitingOn(event: string) {
  await vi.waitFor(
    async () => {
      const ended = await db().$queryRaw<Array<{ ok: boolean }>>`
        SELECT pg_terminate_backend(pid) AS ok FROM pg_stat_activity
        WHERE wait_event = ${event} AND pid <> pg_backend_pid()
      `;
      expect(ended).toEqual([{ ok: true }]);
    },
    { timeout: 30_000, interval: 50 },
  );
}

/**
 * The restore's commit reaches the disk, and its answer never the worker. The
 * test server runs with `synchronous_commit` off, so only the restore waits.
 */
async function loseTheAnswer() {
  await db().$executeRawUnsafe(
    "ALTER SYSTEM SET synchronous_standby_names = 'nobody'",
  );
  await reload();
  lastStep(async ({ tx }) => {
    const [row] = await tx.$queryRaw<Array<{ names: string }>>`
      SELECT current_setting('synchronous_standby_names') AS names`;
    expect(row!.names).toBe("nobody");
    await tx.$executeRawUnsafe("SET LOCAL synchronous_commit = 'on'");
  });
}

function queueBoss() {
  return {
    send: vi.fn(async () => "boss-2"),
    complete: vi.fn(async () => ({})),
  } as unknown as PgBoss;
}

/** What the sweep makes of the job once its worker has been silent. */
async function sweepLater(jobId: string) {
  await db().backupRestoreJob.update({
    where: { id: jobId },
    data: { heartbeatAt: new Date(Date.now() - 10 * 60_000) },
  });
  return sweepInterruptedRestores(queueBoss());
}

/** Restoring the kept copy brings today back. */
async function expectUndo(userId: string) {
  const kept = await undoCopies(userId);
  expect(kept).toHaveLength(1);
  const undone = await restoreBackup({
    backup: kept[0]!,
    actorUserId: userId,
    ipAddress: null,
    restoreInstanceSettings: false,
  });
  expect(undone).toMatchObject({ ok: true });
  expect(await weights(userId)).toEqual([TODAY]);
}

describe("a restore whose commit was not answered", () => {
  it("is reported as restored, and keeps the copy that undoes it", async () => {
    const { user, job } = await queuedRestore();
    await loseTheAnswer();
    const cut = endBackendWaitingOn("SyncRep");
    await expect(runBackupRestoreJob(job.id)).rejects.toThrow();
    await cut;

    expect(await weights(user.id)).toEqual([SUNDAY]);
    const row = await jobRow(job.id);
    expect(row.status).toBe("failed");
    expect(row.committedAt).not.toBeNull();
    expect(row.failure).toMatchObject({ code: "failed_after_commit" });
    expect(JSON.stringify(row.failure)).not.toContain("Nothing was changed");

    for (const step of added.splice(0)) steps.splice(steps.indexOf(step), 1);
    await expectUndo(user.id);
  });

  it("is not called undone when no job keeps a record of it", async () => {
    const { user, sunday } = await queuedRestore();
    await loseTheAnswer();
    const cut = endBackendWaitingOn("SyncRep");
    const outcome = await restoreBackup({
      backup: sunday,
      actorUserId: user.id,
      ipAddress: null,
      restoreInstanceSettings: false,
    });
    await cut;
    expect(outcome).toMatchObject({ ok: false, code: "outcome_unknown" });
    expect(JSON.stringify(outcome)).not.toContain("Nothing was changed");
    expect(await weights(user.id)).toEqual([SUNDAY]);
    expect(await undoCopies(user.id)).toHaveLength(1);
  });

  it("stays open while the database is away, and the sweep finds the commit", async () => {
    const { user, job } = await queuedRestore();
    await loseTheAnswer();
    lastStep(async () => {
      database.away = true;
    });
    const cut = endBackendWaitingOn("SyncRep");
    expect((await runBackupRestoreJob(job.id)).ok).toBe(false);
    await cut;
    expect(await jobRow(job.id)).toMatchObject({
      status: "running",
      failure: null,
    });
    expect(await undoCopies(user.id)).toHaveLength(1);

    // Not even an expired window takes a copy whose restore is still open.
    await db().dataBackup.updateMany({
      where: { type: { startsWith: "PRE_RESTORE_" } },
      data: { createdAt: new Date("2020-01-01T00:00:00.000Z") },
    });
    await processDueAccountDeletions();
    expect(await undoCopies(user.id)).toHaveLength(1);

    database.away = false;
    expect(await sweepLater(job.id)).toEqual({ requeued: 0, failed: 1 });
    expect((await jobRow(job.id)).failure).toMatchObject({
      code: "failed_after_commit",
    });
    expect(await undoCopies(user.id)).toHaveLength(1);
    await processDueAccountDeletions();
    expect(await undoCopies(user.id)).toHaveLength(0);
  });
});

describe("a restore that was rolled back", () => {
  it("is started again when the database was away at its end", async () => {
    const { user, job } = await queuedRestore();
    lastStep(async () => {
      database.away = true;
      throw new Error("server closed the connection");
    });
    expect((await runBackupRestoreJob(job.id)).ok).toBe(false);
    expect(await jobRow(job.id)).toMatchObject({
      status: "running",
      failure: null,
      committedAt: null,
    });
    expect(await weights(user.id)).toEqual([TODAY]);
    expect(await undoCopies(user.id)).toHaveLength(1);

    database.away = false;
    for (const step of added.splice(0)) steps.splice(steps.indexOf(step), 1);
    expect(await sweepLater(job.id)).toEqual({ requeued: 1, failed: 0 });
    expect((await runBackupRestoreJob(job.id)).ok).toBe(true);
    expect(await weights(user.id)).toEqual([SUNDAY]);
    await expectUndo(user.id);
  });

  it("drops its copy", async () => {
    const { user, job } = await queuedRestore();
    lastStep(async () => {
      throw new Error("a step failed");
    });
    expect((await runBackupRestoreJob(job.id)).ok).toBe(false);
    expect((await jobRow(job.id)).failure).toMatchObject({
      code: "transaction_failed",
    });
    expect(await weights(user.id)).toEqual([TODAY]);
    expect(await undoCopies(user.id)).toHaveLength(0);
  });

  it("drops its copy when the connection was cut before the commit was done", async () => {
    const { user, job } = await queuedRestore();
    await db().$executeRawUnsafe(`
      CREATE FUNCTION test_slow_commit() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN PERFORM pg_sleep(60); RETURN NULL; END $$`);
    await db().$executeRawUnsafe(`
      CREATE CONSTRAINT TRIGGER test_slow_commit AFTER UPDATE
      ON backup_restore_jobs DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
      WHEN (NEW.committed_at IS NOT NULL AND OLD.committed_at IS NULL)
      EXECUTE FUNCTION test_slow_commit()`);
    const cut = endBackendWaitingOn("PgSleep");
    expect((await runBackupRestoreJob(job.id)).ok).toBe(false);
    await cut;
    expect(await jobRow(job.id)).toMatchObject({
      status: "failed",
      committedAt: null,
      failure: { code: "transaction_failed" },
    });
    expect(await weights(user.id)).toEqual([TODAY]);
    expect(await undoCopies(user.id)).toHaveLength(0);
  });
});

describe("a worker that comes back after its job was given away", () => {
  it("leaves the copy of the start that replaced it alone", async () => {
    const { user, job } = await queuedRestore();
    // While the first worker is stuck behind its copy, the job is queued
    // again and a second worker restores it to the end.
    writer.after = async () => {
      expect(await sweepLater(job.id)).toEqual({ requeued: 1, failed: 0 });
      expect((await runBackupRestoreJob(job.id)).ok).toBe(true);
    };
    expect((await runBackupRestoreJob(job.id)).ok).toBe(false);
    expect(await jobRow(job.id)).toMatchObject({
      status: "succeeded",
      attempts: 2,
    });
    expect(await weights(user.id)).toEqual([SUNDAY]);
    await expectUndo(user.id);
  });
});
