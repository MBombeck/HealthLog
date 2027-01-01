/**
 * Deleting every reading of an account while a phone page writes them must
 * not deadlock.
 *
 * A history page settles up to 200 stored readings in one transaction (#2174),
 * so it holds many row locks at once. A restore and both "delete all data"
 * actions delete all readings of the account in one statement. When the
 * delete reached a reading the page had already updated while the page still
 * needed one the delete had already taken, Postgres cancelled one of the two;
 * when that was the restore or the wipe, all of it rolled back.
 *
 * This file builds that order. The page updates the newest day first, the
 * delete walks the readings from the oldest on, and a row trigger holds the
 * page right after its first row lock until somebody waits for a lock. What
 * must hold for each of the three: the page lands, the delete goes through
 * after it, and neither is a deadlock victim. The Android page has a write
 * path of its own (`HealthConnectSink`), so it gets the same case, once for
 * each statement that changes stored rows.
 *
 * The other statements of the two phones that write many readings at once are
 * held to the rule itself: each waits for the account's measurement lock
 * before it writes a row.
 *
 * Mutation check: remove `lockMeasurementUser` from `lockAccountReadings`
 * (`restore-lock.ts`) and every deadlock case fails; remove it from
 * `underMeasurementLock` and every Health Connect case and the whole second
 * block fail.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { DELETE as wipeEveryAccount } from "@/app/api/admin/data/route";
import { DELETE as deleteByExternalIds } from "@/app/api/measurements/by-external-ids/route";
import { DELETE as wipeAccount } from "@/app/api/settings/data/route";
import { streamFullBackupJson } from "@/lib/export/full-backup-stream";
import { lockMeasurementUser } from "@/lib/export/restore-lock";
import { storeBackupBlob } from "@/lib/export/store-backup-blob";
import { ingestHealthConnectBatch } from "@/lib/health-connect/batch";
import {
  HealthConnectSink,
  type PendingRow,
} from "@/lib/import/health-connect/sink";
import { hcDailyStatsExternalId } from "@/lib/import/health-connect/mapper";
import { deleteMatching } from "@/lib/measurements/delete-matching";
import { readBackupRestoreJob } from "@/lib/jobs/backup-restore-view";
import { reconcileExternalMeasurementsInChunks } from "@/lib/measurements/reconcile-in-chunks";
import {
  personDeletion,
  type RecordWriteOrigin,
} from "@/lib/sync/tombstone-repost";

import { cookieJar, headerJar } from "./mock-next-headers";
import { startRestoreJob } from "./restore-job-driver";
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

const prisma = getPrismaClient();
const OWNER = "readings-delete-owner";
const BYSTANDER = "readings-delete-bystander";
const DAYS = 40;
const PIXEL = "com.example.scale|Pixel";

const noon = (day: number) => new Date(Date.UTC(2026, 0, 1 + day, 12));
const externalId = (day: number) =>
  `stats:HKQuantityTypeIdentifierStepCount:${noon(day).toISOString().slice(0, 10)}`;

async function dropTrigger() {
  await prisma.$executeRawUnsafe(
    `DROP TRIGGER IF EXISTS readings_delete_hold ON measurements`,
  );
  await prisma.$executeRawUnsafe(
    `DROP FUNCTION IF EXISTS readings_delete_hold()`,
  );
}

/** Hold the update of the newest day until another backend waits for a lock. */
async function holdThePage() {
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION readings_delete_hold() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      FOR i IN 1..200 LOOP
        PERFORM pg_sleep(0.05);
        PERFORM pg_stat_clear_snapshot();
        EXIT WHEN EXISTS (
          SELECT 1 FROM pg_stat_activity
           WHERE datname = current_database() AND wait_event_type = 'Lock'
        );
      END LOOP;
      RETURN NEW;
    END $$`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER readings_delete_hold BEFORE UPDATE ON measurements
       FOR EACH ROW WHEN (OLD.id = 'day-${DAYS - 1}')
       EXECUTE FUNCTION readings_delete_hold()`,
  );
}

/** Send every day's total again with a changed value, newest day first. */
function sendPage() {
  return reconcileExternalMeasurementsInChunks(
    prisma,
    Array.from({ length: DAYS }, (_, i) => DAYS - 1 - i).map((day) => ({
      userId: OWNER,
      type: "ACTIVITY_STEPS" as const,
      source: "APPLE_HEALTH" as const,
      value: 9000 + day,
      unit: "steps",
      measuredAt: noon(day),
      externalId: externalId(day),
    })),
    { exactExternalMatch: "update" },
    { onChunkFailure: "fail" },
  );
}

const recordUuid = (day: number) =>
  `00000000-0000-4000-8000-${String(day).padStart(12, "0")}`;

/** Replace the days with Health Connect weights, in the same order. */
async function storeHealthConnectWeights(stored: object = {}) {
  await prisma.measurement.deleteMany({ where: { userId: OWNER } });
  await prisma.measurement.createMany({
    data: Array.from({ length: DAYS }, (_, day) => ({
      id: `day-${day}`,
      userId: OWNER,
      type: "WEIGHT" as const,
      value: 70,
      unit: "kg",
      source: "HEALTH_CONNECT" as const,
      measuredAt: noon(day),
      externalId: `hc:${recordUuid(day)}`,
      ...stored,
    })),
  });
}

/** Send every Health Connect weight again, newest day first. */
function sendHealthConnectPage(
  value: number,
  record: Pick<PendingRow, "origin" | "recordingMethod" | "note"> = {},
  from: RecordWriteOrigin = "sync",
) {
  return new HealthConnectSink(prisma, OWNER, from).writeRows(
    Array.from({ length: DAYS }, (_, i) => DAYS - 1 - i).map((day) => ({
      type: "WEIGHT" as const,
      value,
      measuredAt: noon(day),
      externalId: `hc:${recordUuid(day)}`,
      sleepStage: null,
      deviceType: null,
      ...record,
    })),
    { sameReadingCheck: true, hourlyPulse: false },
  );
}

async function untilThePageHolds() {
  for (let i = 0; i < 200; i++) {
    const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM pg_stat_activity
       WHERE wait_event = 'PgSleep' AND datname = current_database()
    `;
    if (Number(row?.n ?? 0) > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the page never reached the newest day");
}

/**
 * Whether the page stopped at its first row holds an advisory lock. The hold
 * sleeps in short steps and is awake between two of them, so this looks until
 * it finds the page asleep and only then reads its locks.
 */
async function heldPageHoldsTheLock(): Promise<boolean> {
  for (let i = 0; i < 200; i++) {
    const [page] = await prisma.$queryRaw<Array<{ holds: boolean }>>`
      SELECT EXISTS (
               SELECT 1 FROM pg_locks l
                WHERE l.pid = a.pid AND l.locktype = 'advisory' AND l.granted
             ) AS holds
        FROM pg_stat_activity a
       WHERE a.wait_event = 'PgSleep' AND a.datname = current_database()
    `;
    if (page) return page.holds;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("the page is no longer held");
}

const wipeRequest = (path: string, confirm: string) =>
  new Request(`http://localhost${path}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ confirm }),
  }) as unknown as Parameters<typeof wipeAccount>[0];

beforeEach(async () => {
  await dropTrigger();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  for (const id of [OWNER, BYSTANDER]) {
    await prisma.user.create({
      data: { id, username: id, role: "ADMIN", timezone: "UTC" },
    });
  }
  const session = await prisma.session.create({
    data: { userId: OWNER, expiresAt: new Date(Date.now() + 600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  await prisma.measurement.createMany({
    data: Array.from({ length: DAYS }, (_, day) => ({
      id: `day-${day}`,
      userId: OWNER,
      type: "ACTIVITY_STEPS" as const,
      value: 1000 + day,
      unit: "steps",
      source: "APPLE_HEALTH" as const,
      measuredAt: noon(day),
      externalId: externalId(day),
    })),
  });
  // Enough other readings that the page's update looks each of its rows up by
  // key, in the order it was sent, as it does on a real table.
  await prisma.$executeRaw`
    INSERT INTO measurements (id, user_id, type, value, unit, source, measured_at, updated_at)
    SELECT 'filler-' || n, ${BYSTANDER}, 'PULSE', 60, 'bpm', 'APPLE_HEALTH',
           timestamp '2020-01-01' + n * interval '1 minute', now()
      FROM generate_series(1, 20000) AS n`;
  await prisma.$executeRawUnsafe(`ANALYZE measurements`);
});

afterEach(dropTrigger);

afterAll(async () => {
  await truncateAllTables(prisma);
});

async function expectThePageLanded(
  page: Promise<ReadonlyArray<{ status: string }>>,
  status = "updated",
) {
  const verdicts = await page;
  expect(verdicts.map((v) => v.status)).toEqual(
    Array.from({ length: DAYS }, () => status),
  );
}

describe("deleting an account's readings while a page writes them", () => {
  it("a restore waits for the page and then goes through", async () => {
    const { id: backupId } = await storeBackupBlob(
      prisma,
      { userId: OWNER, type: "WEEKLY_AUTO" },
      (write) =>
        streamFullBackupJson(prisma, OWNER, write, {
          purpose: "disaster-recovery",
        }),
    );
    await holdThePage();
    const page = sendPage();
    await untilThePageHolds();
    const restore = await startRestoreJob(OWNER, backupId);
    const [, run] = await Promise.allSettled([page, restore.done]);

    const job = await readBackupRestoreJob(restore.jobId);
    expect(job?.status, JSON.stringify(job?.failure)).toBe("succeeded");
    expect(run.status).toBe("fulfilled");
    await expectThePageLanded(page);
    const days = await prisma.measurement.findMany({
      where: { userId: OWNER },
      orderBy: { measuredAt: "asc" },
      select: { value: true },
    });
    expect(days.map((d) => d.value)).toEqual(
      Array.from({ length: DAYS }, (_, day) => 1000 + day),
    );
  }, 60_000);

  it("the wipe of one account waits for the page and then goes through", async () => {
    await holdThePage();
    const page = sendPage();
    await untilThePageHolds();
    const response = await wipeAccount(
      wipeRequest("/api/settings/data", "DELETE"),
    );

    expect(response.status).toBe(200);
    await expectThePageLanded(page);
    expect(await prisma.measurement.count({ where: { userId: OWNER } })).toBe(
      0,
    );
    expect(
      await prisma.measurement.count({ where: { userId: BYSTANDER } }),
    ).toBe(20_000);
  }, 60_000);

  it("the wipe of the whole server waits for the page and then goes through", async () => {
    await holdThePage();
    const page = sendPage();
    await untilThePageHolds();
    const response = await wipeEveryAccount(
      wipeRequest("/api/admin/data", "DELETE ALL"),
    );

    expect(response.status).toBe(200);
    await expectThePageLanded(page);
    expect(await prisma.measurement.count()).toBe(0);
  }, 60_000);

  it.each<
    [string, string, () => ReturnType<typeof sendHealthConnectPage>, object?]
  >([
    ["with changed values", "updated", () => sendHealthConnectPage(71)],
    [
      "naming the origin",
      "unchanged",
      () => sendHealthConnectPage(70, { origin: PIXEL }),
    ],
    [
      "naming how each was recorded",
      "unchanged",
      () => sendHealthConnectPage(70, { recordingMethod: "AUTOMATIC" }),
    ],
    [
      "with a note for each",
      "updated",
      () => sendHealthConnectPage(70, { note: "after breakfast" }),
    ],
    [
      "bringing deleted readings back from a file",
      "updated",
      () => sendHealthConnectPage(70, {}, "file-import"),
      personDeletion(),
    ],
  ])(
    "the wipe of one account waits for a Health Connect page %s",
    async (_name, status, send, stored = {}) => {
      await storeHealthConnectWeights(stored);
      await holdThePage();
      const page = send();
      await untilThePageHolds();
      // The page has stopped at its first row: it must hold the lock by now,
      // whatever order the database walks the rest in.
      const holdsTheLock = await heldPageHoldsTheLock();
      const response = await wipeAccount(
        wipeRequest("/api/settings/data", "DELETE"),
      );

      expect(holdsTheLock).toBe(true);
      expect(response.status).toBe(200);
      await expectThePageLanded(page, status);
      expect(await prisma.measurement.count({ where: { userId: OWNER } })).toBe(
        0,
      );
    },
    60_000,
  );
});

describe("a phone writing many readings in one statement", () => {
  const written = {
    value: { value: 71 },
    deleted: { deletedAt: { not: null } },
  };

  it.each<
    [string, "stored" | "none" | "iphone", object, () => Promise<unknown>]
  >([
    [
      "a Health Connect page of new readings",
      "none",
      written.value,
      () => sendHealthConnectPage(71),
    ],
    [
      "a Health Connect page with deletes",
      "stored",
      written.deleted,
      () =>
        ingestHealthConnectBatch({
          userId: OWNER,
          phone: { deviceId: "phone", model: null, pairedAt: new Date(0) },
          timezone: "UTC",
          records: [],
          aggregates: [],
          deletes: Array.from({ length: DAYS }, (_, day) => recordUuid(day)),
          leavesOut: () => false,
        }),
    ],
    [
      "the iPhone's delete by external id",
      "iphone",
      written.deleted,
      () =>
        deleteByExternalIds(
          new Request("http://localhost/api/measurements/by-external-ids", {
            method: "DELETE",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              externalIds: Array.from({ length: DAYS }, (_, day) =>
                externalId(day),
              ),
            }),
          }) as unknown as Parameters<typeof deleteByExternalIds>[0],
        ),
    ],
  ])(
    "%s waits for the account's lock",
    async (_name, before, landed, write) => {
      if (before === "stored") await storeHealthConnectWeights();
      if (before === "none") {
        await prisma.measurement.deleteMany({ where: { userId: OWNER } });
      }
      const countLanded = () =>
        prisma.measurement.count({ where: { userId: OWNER, ...landed } });

      let writing: Promise<unknown> | undefined;
      let settled = false;
      await prisma.$transaction(
        async (tx) => {
          await lockMeasurementUser(tx, OWNER);
          writing = write().finally(() => {
            settled = true;
          });
          writing.catch(() => {});
          let waits = false;
          for (let i = 0; i < 200 && !waits && !settled; i++) {
            const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
              SELECT count(*) AS n FROM pg_stat_activity
               WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
                 AND datname = current_database()
            `;
            waits = Number(row?.n ?? 0) > 0;
            if (!waits) await new Promise((r) => setTimeout(r, 25));
          }
          expect(waits, "the write did not wait for the lock").toBe(true);
          expect(await countLanded()).toBe(0);
        },
        { timeout: 30_000 },
      );
      await writing;
      expect(await countLanded()).toBe(DAYS);
    },
    60_000,
  );
});

describe("a phone page that confirms the day totals of an export", () => {
  it("takes the account's lock once, not once for each day", async () => {
    const days = Array.from({ length: DAYS }, (_, day) => ({
      dayKey: noon(day).toISOString().slice(0, 10),
      value: 1000 + day,
    }));
    await prisma.measurement.deleteMany({ where: { userId: OWNER } });
    await new HealthConnectSink(prisma, OWNER, "file-import").writeDayTotals(
      "ACTIVITY_STEPS",
      days,
      "UTC",
    );
    let transactions = 0;
    const counting = new Proxy(prisma, {
      get(target, name) {
        if (name === "$transaction") transactions += 1;
        return Reflect.get(target, name, target);
      },
    });
    const computedAt = new Date("2026-03-01T08:00:00Z");
    const { outcomes } = await new HealthConnectSink(
      counting,
      OWNER,
      "sync",
    ).writeDayTotals(
      "ACTIVITY_STEPS",
      days.map((d) => ({ ...d, computedAt })),
      "UTC",
    );

    expect(outcomes.every((o) => o.status === "unchanged")).toBe(true);
    expect(transactions).toBe(1);
    expect(
      await prisma.measurement.count({
        where: {
          userId: OWNER,
          externalId: hcDailyStatsExternalId("ACTIVITY_STEPS", days[0]!.dayKey),
          statsComputedAt: computedAt,
        },
      }),
    ).toBe(1);
    expect(
      await prisma.measurement.count({
        where: { userId: OWNER, statsComputedAt: computedAt },
      }),
    ).toBe(DAYS);
  });
});

describe("deleting all matching while a sync rewrites half a blood pressure", () => {
  // A Withings sync changes a stored value without the account's lock, so
  // waiting for the lock is no protection.
  it.each([
    ["the half the filter names", "sys-1"],
    ["the half that goes along", "dia-1"],
  ])("keeps the whole reading when it is %s", async (_name, rewritten) => {
    await prisma.measurement.deleteMany({ where: { userId: OWNER } });
    await prisma.measurement.createMany({
      data: [0, 1, 2].flatMap((day) =>
        (["SYS", "DIA"] as const).map((half) => ({
          id: `${half.toLowerCase()}-${day}`,
          userId: OWNER,
          type: `BLOOD_PRESSURE_${half}` as const,
          value: half === "SYS" ? 120 : 80,
          unit: "mmHg",
          source: "WITHINGS" as const,
          measuredAt: noon(day),
        })),
      ),
    });

    let deleting: ReturnType<typeof deleteMatching> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await lockMeasurementUser(tx, OWNER);
        deleting = deleteMatching(OWNER, { type: "BLOOD_PRESSURE_SYS" }, 3);
        deleting.catch(() => {});
        await vi.waitFor(
          async () => {
            const [row] = await prisma.$queryRaw<Array<{ n: bigint }>>`
              SELECT count(*) AS n FROM pg_stat_activity
               WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
                 AND datname = current_database()
            `;
            expect(Number(row?.n ?? 0)).toBeGreaterThan(0);
          },
          { timeout: 10_000, interval: 25 },
        );
        await prisma.measurement.update({
          where: { id: rewritten },
          data: { value: 99 },
        });
      },
      { timeout: 30_000 },
    );

    expect(await deleting).toMatchObject({ kind: "deleted", deleted: 4 });
    const left = await prisma.measurement.findMany({
      where: { userId: OWNER, deletedAt: null },
      orderBy: { id: "asc" },
      select: { id: true },
    });
    expect(left.map((r) => r.id)).toEqual(["dia-1", "sys-1"]);
  });
});
