/**
 * The copies around a restore, against a real Postgres.
 *
 * An operator who wants last Sunday back presses "Backup now" to be safe and
 * then restores. Both steps used to destroy something: the first wrote today
 * over every account's weekly copy, the second replaced the account without
 * keeping what it held. Pinned here: a manual run has a copy of its own, a
 * restore stores the present state first and says no when it cannot, that copy
 * restores like any other, goes away when the restore did not happen, and
 * outlives a host that erases immediately.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "pg-boss";

import { processDueAccountDeletions } from "@/lib/jobs/account-deletion-purge";
import type { DataBackupPayload } from "@/lib/jobs/data-backup-policy";
import { handleDataBackup } from "@/lib/jobs/reminder/backup-handlers";
import {
  RESTORE_CLEAR_STEPS,
  type RestoreStep,
} from "@/lib/export/backup-domains";
import { restoreBackup } from "@/lib/export/restore-backup";
import {
  STORED_BACKUP_SELECT,
  storedBackupIdentity,
} from "@/lib/export/stored-backup";
import { backupDigest, runBackupRestoreJob } from "@/lib/jobs/backup-restore";
import { readReadinessInputs } from "@/lib/recovery/readiness";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const writer = vi.hoisted(() => ({
  fails: false,
  copies: 0,
  /** Runs once, right after a copy was written. */
  after: null as (() => Promise<void>) | null,
}));
vi.mock("@/lib/export/account-copy", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/export/account-copy")>();
  return {
    writeAccountCopy: async (
      ...args: Parameters<typeof actual.writeAccountCopy>
    ): ReturnType<typeof actual.writeAccountCopy> => {
      if (writer.fails) throw new Error("no space left");
      const written = await actual.writeAccountCopy(...args);
      writer.copies += 1;
      const { after } = writer;
      writer.after = null;
      await after?.();
      return written;
    },
  };
});

/**
 * The job's commit mark as another connection reads it at each sync stamp: the
 * last step but one of the transaction, and the first one after it.
 */
const syncStamps = vi.hoisted(() => ({ mark: [] as (Date | null)[] }));
vi.mock("@/lib/sync/reset", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sync/reset")>();
  return {
    ...actual,
    stampSyncReset: async (
      ...args: Parameters<typeof actual.stampSyncReset>
    ) => {
      const job = await getPrismaClient().backupRestoreJob.findFirst();
      syncStamps.mark.push(job?.committedAt ?? null);
      return actual.stampSyncReset(...args);
    },
  };
});

const DAY = 86_400_000;
const SUNDAY = 80;
const TODAY = 75;
const LATE = 72;

beforeEach(async () => {
  writer.fails = false;
  writer.after = null;
  vi.unstubAllEnvs();
  await truncateAllTables(getPrismaClient());
});

const run = (data: DataBackupPayload | null) =>
  handleDataBackup([
    { id: "job", name: "data-backup", data } as Job<DataBackupPayload | null>,
  ]);

async function weigh(userId: string, value: number, id?: string) {
  await getPrismaClient().measurement.create({
    data: {
      ...(id ? { id } : {}),
      userId,
      type: "WEIGHT",
      value,
      unit: "kg",
      measuredAt: new Date(`2026-07-${String(100 - value)}T07:00:00.000Z`),
      source: "MANUAL",
    },
  });
}

const weights = async (userId: string) =>
  (
    await getPrismaClient().measurement.findMany({
      where: { userId },
      orderBy: { value: "desc" },
    })
  ).map((m) => m.value);

const copies = async (userId: string) =>
  (
    await getPrismaClient().dataBackup.findMany({
      where: { userId },
      orderBy: { type: "asc" },
    })
  ).map((row) => row.type);

const copy = (userId: string, type: string | { startsWith: string }) =>
  getPrismaClient().dataBackup.findFirstOrThrow({
    where: { userId, type },
    select: { ...STORED_BACKUP_SELECT, type: true, createdAt: true },
  });

async function restoreCopy(userId: string, backupId: string, at?: Date) {
  const backup = await getPrismaClient().dataBackup.findUniqueOrThrow({
    where: { id: backupId },
    select: STORED_BACKUP_SELECT,
  });
  return restoreBackup({
    backup,
    actorUserId: userId,
    ipAddress: null,
    restoreInstanceSettings: false,
    requestedAt: at,
  });
}

/** The account as last Sunday's copy has it, and a reading since. */
async function sundayAndSince() {
  const user = await makeUser();
  await weigh(user.id, SUNDAY);
  await run(null);
  const sunday = await copy(user.id, "WEEKLY_AUTO");
  await getPrismaClient().measurement.deleteMany({
    where: { userId: user.id },
  });
  await weigh(user.id, TODAY);
  return { user, sunday };
}

describe("a manual run", () => {
  it("leaves the weekly copy of every account alone, and is replaced by the next", async () => {
    const { user, sunday } = await sundayAndSince();
    const other = await makeUser();
    await run(null);
    const before = await copy(other.id, "WEEKLY_AUTO");
    expect((await run({ manual: true })).ok).toBe(true);
    expect((await run({ manual: true })).ok).toBe(true);

    expect(await copies(user.id)).toEqual(["MANUAL", "WEEKLY_AUTO"]);
    expect(await copy(other.id, "WEEKLY_AUTO")).toEqual(before);
    // The weekly run of this test replaced its own copy, as it should.
    expect((await copy(user.id, "WEEKLY_AUTO")).id).toBe(sunday.id);
  });

  it("answers an overdue weekly copy, as it did when it wrote that one", async () => {
    const user = await makeUser();
    await run(null);
    await getPrismaClient().dataBackup.updateMany({
      data: { createdAt: new Date(Date.now() - 20 * DAY) },
    });
    await run({ manual: true });
    const manual = await copy(user.id, "MANUAL");
    expect((await readReadinessInputs()).weekly.accounts).toEqual([
      {
        createdAt: expect.any(Date),
        lastCopyAt: manual.createdAt,
        lastAttemptFailed: false,
      },
    ]);
  });
});

describe("a restore", () => {
  it("brings Sunday back after a manual run, and keeps today to undo it", async () => {
    const { user, sunday } = await sundayAndSince();
    await run({ manual: true });
    const at = new Date("2026-07-30T10:00:00.000Z");
    expect(await restoreCopy(user.id, sunday.id, at)).toMatchObject({
      ok: true,
    });
    expect(await weights(user.id)).toEqual([SUNDAY]);
    expect(await copies(user.id)).toEqual([
      "MANUAL",
      `PRE_RESTORE_${at.getTime()}`,
      "WEEKLY_AUTO",
    ]);
    expect(await copy(user.id, "WEEKLY_AUTO")).toEqual(sunday);

    const kept = await copy(user.id, { startsWith: "PRE_RESTORE_" });
    expect(await restoreCopy(user.id, kept.id)).toMatchObject({ ok: true });
    expect(await weights(user.id)).toEqual([TODAY]);
  });

  it("keeps a reading that arrived while the present state was copied", async () => {
    const { user, sunday } = await sundayAndSince();
    writer.after = () => weigh(user.id, LATE);
    writer.copies = 0;
    expect(await restoreCopy(user.id, sunday.id)).toMatchObject({ ok: true });
    expect(writer.copies).toBe(2);
    expect(await weights(user.id)).toEqual([SUNDAY]);
    expect(await copies(user.id)).toHaveLength(2);

    const kept = await copy(user.id, { startsWith: "PRE_RESTORE_" });
    writer.copies = 0;
    expect(await restoreCopy(user.id, kept.id)).toMatchObject({ ok: true });
    // Nothing arrived this time, so the one copy stands.
    expect(writer.copies).toBe(1);
    expect(await weights(user.id)).toEqual([TODAY, LATE]);
  });

  /** A dose, a mood and a lab value, entered by hand. */
  async function enterByHand(userId: string) {
    const db = getPrismaClient();
    const at = new Date("2026-07-28T07:00:00.000Z");
    const medication = await db.medication.findFirstOrThrow({
      where: { userId },
    });
    await db.medicationIntakeEvent.create({
      data: {
        userId,
        medicationId: medication.id,
        scheduledFor: at,
        takenAt: at,
      },
    });
    await db.moodEntry.create({
      data: {
        userId,
        date: "2026-07-28",
        mood: "GUT",
        score: 4,
        source: "MANUAL",
        moodLoggedAt: at,
      },
    });
    await enterLab(userId);
  }

  async function enterLab(userId: string) {
    await getPrismaClient().labResult.create({
      data: {
        userId,
        analyte: "TSH",
        value: 2,
        unit: "mU/L",
        takenAt: new Date("2026-07-28T07:00:00.000Z"),
      },
    });
  }

  const held = async (userId: string) => {
    const where = { userId };
    const db = getPrismaClient();
    return {
      doses: await db.medicationIntakeEvent.count({ where }),
      moods: await db.moodEntry.count({ where }),
      labs: await db.labResult.count({ where }),
    };
  };

  const undo = async (userId: string) => {
    const kept = await copy(userId, { startsWith: "PRE_RESTORE_" });
    expect(await restoreCopy(userId, kept.id)).toMatchObject({ ok: true });
  };

  it("keeps every other entry that arrived while the present state was copied", async () => {
    const { user, sunday } = await sundayAndSince();
    await getPrismaClient().medication.create({
      data: { userId: user.id, name: "Dailyx", dose: "5 mg" },
    });
    writer.after = () => enterByHand(user.id);
    writer.copies = 0;
    expect(await restoreCopy(user.id, sunday.id)).toMatchObject({ ok: true });
    expect(writer.copies).toBe(2);
    expect(await held(user.id)).toEqual({ doses: 0, moods: 0, labs: 0 });
    await undo(user.id);
    expect(await held(user.id)).toEqual({ doses: 1, moods: 1, labs: 1 });
  });

  it("notices a change to a row that hangs off another", async () => {
    const { user, sunday } = await sundayAndSince();
    const db = getPrismaClient();
    const medication = await db.medication.create({
      data: { userId: user.id, name: "Dailyx", dose: "5 mg" },
    });
    writer.after = async () => {
      await db.medicationSchedule.create({
        data: {
          medicationId: medication.id,
          windowStart: "08:00",
          windowEnd: "10:00",
        },
      });
    };
    expect(await restoreCopy(user.id, sunday.id)).toMatchObject({ ok: true });
    await undo(user.id);
    expect(
      await db.medicationSchedule.count({
        where: { medication: { userId: user.id } },
      }),
    ).toBe(1);
  });

  it("keeps a reading that arrived while the copy was taken again", async () => {
    const { user, sunday } = await sundayAndSince();
    writer.after = async () => {
      await weigh(user.id, LATE);
      writer.after = () => weigh(user.id, LATE - 1);
    };
    expect(await restoreCopy(user.id, sunday.id)).toMatchObject({ ok: true });
    await undo(user.id);
    expect(await weights(user.id)).toEqual([TODAY, LATE, LATE - 1]);
  });

  it("keeps an entry that arrived while the account was being emptied", async () => {
    const { user, sunday } = await sundayAndSince();
    const steps = RESTORE_CLEAR_STEPS as RestoreStep[];
    const arrives = {
      name: "test: a lab value arrives",
      run: () => enterLab(user.id),
    };
    steps.splice(1, 0, arrives);
    try {
      expect(await restoreCopy(user.id, sunday.id)).toMatchObject({ ok: true });
    } finally {
      steps.splice(steps.indexOf(arrives), 1);
    }
    expect((await held(user.id)).labs).toBe(0);
    await undo(user.id);
    expect((await held(user.id)).labs).toBe(1);
  });

  it("changes nothing when the copy cannot be written a second time", async () => {
    const { user, sunday } = await sundayAndSince();
    writer.after = async () => {
      await weigh(user.id, LATE);
      writer.fails = true;
    };
    expect(await restoreCopy(user.id, sunday.id)).toMatchObject({
      ok: false,
      code: "copy_failed",
    });
    expect(await weights(user.id)).toEqual([TODAY, LATE]);
    expect(await copies(user.id)).toEqual(["WEEKLY_AUTO"]);
    const refusal = await getPrismaClient().auditLog.findFirstOrThrow({
      where: { action: "admin.backups.restore.failed" },
    });
    expect(JSON.stringify(refusal.details)).toContain("no space left");
  });

  it("changes nothing on an account that never holds still", async () => {
    const { user, sunday } = await sundayAndSince();
    let next = LATE;
    const again = async () => {
      await weigh(user.id, next--);
      writer.after = again;
    };
    writer.after = again;
    writer.copies = 0;
    expect(await restoreCopy(user.id, sunday.id)).toMatchObject({
      ok: false,
      code: "copy_failed",
      status: 503,
    });
    expect(writer.copies).toBe(4);
    expect(await weights(user.id)).toEqual([TODAY, LATE, 71, 70, 69]);
    expect(await copies(user.id)).toEqual(["WEEKLY_AUTO"]);
  });

  // A worker that stops between the commit and the mark would run the restore
  // again, and its second copy would hold the restored state.
  it("is marked as committed together with its data", async () => {
    const { user, sunday } = await sundayAndSince();
    const job = await getPrismaClient().backupRestoreJob.create({
      data: {
        userId: user.id,
        actorUserId: user.id,
        backupId: sunday.id,
        backupDigest: backupDigest(storedBackupIdentity(sunday)),
        restoreInstanceSettings: false,
        status: "queued",
      },
    });
    syncStamps.mark = [];
    expect((await runBackupRestoreJob(job.id)).ok).toBe(true);
    expect(await weights(user.id)).toEqual([SUNDAY]);
    expect(syncStamps.mark).toEqual([null, expect.any(Date)]);
  });

  it("changes nothing when the present state cannot be kept", async () => {
    const { user, sunday } = await sundayAndSince();
    writer.fails = true;
    expect(await restoreCopy(user.id, sunday.id)).toMatchObject({
      ok: false,
      code: "copy_failed",
      status: 503,
    });
    expect(await weights(user.id)).toEqual([TODAY]);
    expect(await copies(user.id)).toEqual(["WEEKLY_AUTO"]);
  });

  it("keeps no copy when the restore itself was rolled back", async () => {
    const { user, sunday } = await sundayAndSince();
    // The file's reading is another account's by now, so writing it back
    // meets that row's id.
    const other = await makeUser();
    const { id } = await getPrismaClient().measurement.findFirstOrThrow({
      where: { userId: user.id },
    });
    await getPrismaClient().measurement.delete({ where: { id } });
    await weigh(user.id, TODAY);
    const file = await copyReadingId(sunday.id);
    await weigh(other.id, SUNDAY, file);
    expect(await restoreCopy(user.id, sunday.id)).toMatchObject({
      ok: false,
      code: "transaction_failed",
    });
    expect(await weights(user.id)).toEqual([TODAY]);
    expect(await copies(user.id)).toEqual(["WEEKLY_AUTO"]);
  });

  /** The id of the one reading a stored copy carries. */
  async function copyReadingId(backupId: string): Promise<string> {
    const { openStoredBackup } = await import("@/lib/export/stored-backup");
    const { readStreamedBackup } = await import("@/lib/export/streamed-backup");
    const backup = await getPrismaClient().dataBackup.findUniqueOrThrow({
      where: { id: backupId },
      select: STORED_BACKUP_SELECT,
    });
    let found = "";
    await readStreamedBackup(
      await openStoredBackup(getPrismaClient(), backup),
      {
        onMeasurementChecked: (_, row) => {
          found = row.id ?? "";
        },
      },
    );
    return found;
  }

  it.each([
    ["0", 13, 15],
    ["30", 29, 31],
  ])(
    "keeps its copy for the window, or its default when that is %s",
    async (grace, kept, gone) => {
      vi.stubEnv("ACCOUNT_DELETION_GRACE_DAYS", grace);
      const user = await makeUser();
      await getPrismaClient().dataBackup.createMany({
        data: [kept, gone].map((age) => ({
          userId: user.id,
          type: `PRE_RESTORE_${age}`,
          data: "sealed",
          createdAt: new Date(Date.now() - age * DAY),
        })),
      });
      expect((await processDueAccountDeletions()).expiredCopiesDeleted).toBe(1);
      expect(await copies(user.id)).toEqual([`PRE_RESTORE_${kept}`]);
    },
  );
});
