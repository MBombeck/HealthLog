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
 * after it, and neither is a deadlock victim.
 *
 * Mutation check: remove `lockMeasurementUser` from `lockAccountReadings`
 * (`restore-lock.ts`) and all three cases fail.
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
import { DELETE as wipeAccount } from "@/app/api/settings/data/route";
import { streamFullBackupJson } from "@/lib/export/full-backup-stream";
import { storeBackupBlob } from "@/lib/export/store-backup-blob";
import { readBackupRestoreJob } from "@/lib/jobs/backup-restore-view";
import { reconcileExternalMeasurementsInChunks } from "@/lib/measurements/reconcile-in-chunks";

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

async function expectThePageLanded(page: ReturnType<typeof sendPage>) {
  const verdicts = await page;
  expect(verdicts.map((v) => v.status)).toEqual(
    Array.from({ length: DAYS }, () => "updated"),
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
});
