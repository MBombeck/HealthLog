/**
 * The Apple Health copy of a direct integration's reading stands in for it
 * once that reading goes without the person having deleted it, against real
 * Postgres:
 *
 *   - an ignored range of the integration hides the direct reading and brings
 *     the copy back, whichever of the two came first; taking the range away
 *     leaves one of them;
 *   - the same for a range that ends in the future, and after a restore;
 *   - a record the provider took back;
 *   - never a sample deleted in Apple Health, nor one the person deleted or
 *     keeps out of the Apple Health sync;
 *   - the copy outlives every purge, and the day's figures follow it.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import type { MeasurementType } from "@/generated/prisma/client";
import { encrypt } from "@/lib/crypto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { cleanupExpiredMeasurementTombstones } from "@/lib/jobs/measurement-tombstone-cleanup";
import {
  addSyncExclusion,
  removeSyncExclusion,
} from "@/lib/sync-exclusions/service";
import { parseBackupPayload } from "@/lib/validations/backup";

import { cookieJar, headerJar } from "./mock-next-headers";
import { POST as RESTORE } from "./restore-job-driver";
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
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const prisma = getPrismaClient();
const HOUR = 3_600_000;
/** Yesterday around noon: a whole second, away from both ends of the day. */
const AT = Math.floor(Date.now() / 86_400_000) * 86_400_000 - 12 * HOUR;
const DUPLICATE = "duplicate:same_reading_other_source";
let userId: string;

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const owner = await prisma.user.create({
    data: {
      username: "copies",
      email: "copies@example.test",
      timezone: "UTC",
      role: "ADMIN",
    },
  });
  userId = owner.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + HOUR) },
  });
  cookieJar.set("healthlog_session", session.id);
});

/** A weighing as the Withings app's Apple Health copy. */
function copy(externalId = "w-1", at = AT, extra: object = {}) {
  return {
    hkIdentifier: "HKQuantityTypeIdentifierBodyMass",
    value: 74.2,
    unit: "kg",
    startDate: new Date(at).toISOString(),
    endDate: new Date(at).toISOString(),
    externalId,
    sourceBundleId: "com.withings.wiScaleNG",
    deviceManufacturer: "Withings",
    deviceModel: "Body+",
    ...extra,
  };
}

async function post(...entries: object[]): Promise<string[]> {
  const { POST } = await import("@/app/api/measurements/batch/route");
  const res = await POST(
    new NextRequest("http://localhost/api/measurements/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ entries }),
    }),
  );
  expect(res.status).toBe(200);
  const { data } = (await res.json()) as {
    data: { entries: Array<{ status: string; reason?: string }> };
  };
  return data.entries.map((e) =>
    e.reason ? `${e.status}:${e.reason}` : e.status,
  );
}

/** What the Withings sync writes, and the step it ends its write with. */
async function direct(
  at = AT,
  type: MeasurementType = "WEIGHT",
  value = 74.2,
): Promise<void> {
  await prisma.measurement.create({
    data: {
      userId,
      type,
      value,
      unit: type === "WEIGHT" ? "kg" : "mmHg",
      source: "WITHINGS",
      externalId: `withings:${type}:${at}`,
      measuredAt: new Date(at),
    },
  });
  const { afterProviderWrite } =
    await import("@/lib/integrations/sync-kit/after-write");
  await afterProviderWrite({
    userId,
    provider: "withings",
    touched: [{ type, measuredAt: new Date(at) }],
  });
}

const ignore = async (
  rule: Partial<Parameters<typeof addSyncExclusion>[1]> = {},
) => {
  const added = await addSyncExclusion(userId, {
    source: "WITHINGS",
    type: "WEIGHT",
    fromAt: new Date(AT - HOUR),
    toAt: new Date(AT + HOUR),
    ...rule,
  });
  if (added.kind === "limit") throw new Error("the rule was refused");
  return added;
};

const live = async () =>
  (
    await prisma.measurement.findMany({
      where: { userId, deletedAt: null },
      select: { source: true, type: true },
    })
  )
    .map((r) => `${r.source}:${r.type}`)
    .sort();

const dayCount = async () =>
  (
    await prisma.measurementRollup.findFirst({
      where: { userId, type: "WEIGHT", granularity: "DAY" },
    })
  )?.count;

/** A disaster-recovery backup of the account, restored over an emptied one. */
async function backupAndRestore(): Promise<void> {
  const { payload } = await buildFullBackupPayload(prisma, userId, {
    purpose: "disaster-recovery",
  });
  await prisma.dataBackup.deleteMany({ where: { userId } });
  const backup = await prisma.dataBackup.create({
    data: {
      userId,
      type: "COPY_ROUND_TRIP",
      data: encrypt(
        JSON.stringify(parseBackupPayload(JSON.stringify(payload))),
      ),
    },
  });
  await prisma.measurement.deleteMany({ where: { userId } });
  const res = await RESTORE(
    new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ confirm: "RESTORE" }),
    }) as unknown as Parameters<typeof RESTORE>[0],
    { params: Promise.resolve({ id: backup.id }) },
  );
  expect(res.status).toBe(200);
}

/** The person deletes the direct reading in the list. */
async function deleteDirect(): Promise<void> {
  const { DELETE } = await import("@/app/api/measurements/[id]/route");
  const { id } = await prisma.measurement.findFirstOrThrow({
    where: { userId, source: "WITHINGS" },
  });
  const res = await DELETE(
    new NextRequest(`http://localhost/api/measurements/${id}`, {
      method: "DELETE",
    }),
    { params: Promise.resolve({ id }) },
  );
  expect(res.status).toBe(200);
}

async function deleteMatching(
  filter: object,
  step: { preview: true } | { expectedCount: number },
): Promise<unknown> {
  const { POST } = await import("@/app/api/measurements/delete-matching/route");
  const res = await POST(
    new NextRequest("http://localhost/api/measurements/delete-matching", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...filter, ...step }),
    }),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: unknown }).data;
}

const ORDERS = {
  "the phone was faster": async () => {
    await post(copy());
    await direct();
  },
  "the integration was faster": async () => {
    await direct();
    expect(await post(copy())).toEqual([DUPLICATE]);
  },
};

describe.each(Object.entries(ORDERS))("a copy when %s", (_, both) => {
  beforeEach(async () => {
    await both();
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
  });

  it("comes back with an ignored range and stays the one after it", async () => {
    const rule = await ignore();
    expect(rule).toMatchObject({ hidden: 1 });
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
    expect(await dayCount()).toBe(1);
    expect(await post(copy())).toEqual(["duplicate"]);

    expect(await removeSyncExclusion(userId, rule.id)).toBeTruthy();
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
    // Neither side's next sync makes it two, or none.
    expect(await post(copy())).toEqual(["duplicate"]);
    await post(copy("w-2", AT + 2 * HOUR));
    await direct(AT + 2 * HOUR);
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT", "WITHINGS:WEIGHT"]);
  });

  it("comes back after a restore, and one restored visible stays one", async () => {
    await backupAndRestore();
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
    const rule = await ignore();
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
    await backupAndRestore();
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
    const kept = await prisma.syncExclusion.findFirstOrThrow({
      where: { userId },
    });
    expect(rule.hidden).toBe(1);
    await removeSyncExclusion(userId, kept.id);
    expect(await post(copy())).toEqual(["duplicate"]);
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
  });

  it("comes back years later, past every purge and a restore", async () => {
    const old = new Date(Date.now() - 800 * 86_400_000);
    // Every stamp the copy's tombstone carries, moved back together.
    await prisma.$executeRawUnsafe(
      `UPDATE measurements SET deleted_at = $1, apple_health_deleted_at = $1,
         replaced_by_direct_at = $1 WHERE deleted_at IS NOT NULL`,
      old,
    );
    await cleanupExpiredMeasurementTombstones(prisma);
    await backupAndRestore();
    await ignore();
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
  });

  it("stays away when the sample was deleted in Apple Health", async () => {
    const { DELETE } =
      await import("@/app/api/measurements/by-external-ids/route");
    const res = await DELETE(
      new NextRequest("http://localhost/api/measurements/by-external-ids", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ externalIds: ["w-1"] }),
      }),
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown }).data).toMatchObject({
      deletedCount: 0,
    });
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
    await ignore();
    expect(await live()).toEqual([]);
  });

  it("stays away while the person keeps it out of Apple Health too", async () => {
    await ignore({ source: "APPLE_HEALTH" });
    await ignore();
    expect(await live()).toEqual([]);
  });

  it("stays away when the person deleted the direct reading itself", async () => {
    await deleteDirect();
    await ignore();
    expect(await live()).toEqual([]);
  });

  it("stays refused when an ignored range covers a reading the person deleted", async () => {
    await deleteDirect();
    await ignore();
    expect(await post(copy())).toEqual(["skipped:deleted_in_healthlog"]);
    expect(await live()).toEqual([]);
  });

  it("goes with 'Delete all matching' for Apple Health, uncounted", async () => {
    await post(copy("w-far", AT + 3 * HOUR));
    const filter = { sourceEq: "APPLE_HEALTH" };
    expect(await deleteMatching(filter, { preview: true })).toMatchObject({
      count: 1,
    });
    expect(await deleteMatching(filter, { expectedCount: 1 })).toEqual({
      deleted: 1,
    });
    expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
    await ignore();
    expect(await live()).toEqual([]);
    expect(await post(copy())).toEqual(["skipped:deleted_in_healthlog"]);
  });

  it("stays when 'Delete all matching' names another day", async () => {
    await post(copy("w-far", AT + 3 * HOUR));
    await deleteMatching(
      {
        sourceEq: "APPLE_HEALTH",
        from: new Date(AT + 2 * HOUR).toISOString(),
      },
      { expectedCount: 1 },
    );
    await ignore();
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
  });

  it("is free again once the person lets Apple Health back in", async () => {
    const apple = await ignore({ source: "APPLE_HEALTH" });
    await ignore();
    expect(await live()).toEqual([]);
    await removeSyncExclusion(userId, apple.id);
    expect(await post(copy())).toEqual(["updated"]);
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
  });

  it("comes back when the provider takes its record back", async () => {
    const { takeBackReadings } =
      await import("@/lib/measurements/relayed-copies");
    const rows = await prisma.measurement.findMany({
      where: { userId, source: "WITHINGS" },
      select: { id: true, type: true, measuredAt: true },
    });
    expect(await takeBackReadings(userId, "WITHINGS", rows)).toMatchObject({
      count: 1,
      touched: [{ type: "WEIGHT" }, { type: "WEIGHT" }],
    });
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
  });
});

describe("a range that is still running", () => {
  it("counts each reading once before, during and after it", async () => {
    await post(copy());
    await direct();
    const rule = await ignore({ toAt: new Date(Date.now() + 48 * HOUR) });
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);

    // A new weighing in the range: only the phone's copy is stored.
    const later = AT + 3 * HOUR;
    const { reconcileExternalMeasurements } =
      await import("@/lib/measurements/reconcile-external-measurement");
    const sync = () =>
      prisma.$transaction((tx) =>
        reconcileExternalMeasurements(tx, [
          {
            userId,
            type: "WEIGHT",
            value: 74.2,
            unit: "kg",
            source: "WITHINGS",
            measuredAt: new Date(later),
            externalId: `withings:WEIGHT:${later}`,
          },
        ]),
      );
    expect((await sync())[0]?.status).toBe("excluded");
    expect(await post(copy("w-2", later))).toEqual(["inserted"]);
    expect(await live()).toEqual([
      "APPLE_HEALTH:WEIGHT",
      "APPLE_HEALTH:WEIGHT",
    ]);

    // The range is over: the provider's next look back stores its reading,
    // and that one replaces the copy.
    await prisma.syncExclusion.update({
      where: { id: rule.id },
      data: { toAt: new Date(AT + HOUR) },
    });
    expect((await sync())[0]?.status).toBe("inserted");
    const { afterProviderWrite } =
      await import("@/lib/integrations/sync-kit/after-write");
    await afterProviderWrite({
      userId,
      provider: "withings",
      touched: [{ type: "WEIGHT", measuredAt: new Date(later) }],
    });
    expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT", "WITHINGS:WEIGHT"]);
  });
});

/** Half of a cuff reading as the maker's Apple Health copy. */
const half = (name: string, value: number, at = AT) =>
  copy(`bp-${name}-${at}`, at, {
    hkIdentifier: `HKQuantityTypeIdentifierBloodPressure${name}`,
    unit: "mmHg",
    value,
  });

it("deletes both hidden halves of a blood pressure one of which matches", async () => {
  await direct(AT, "BLOOD_PRESSURE_SYS", 121);
  await direct(AT, "BLOOD_PRESSURE_DIA", 79);
  await post(half("Systolic", 121), half("Diastolic", 79));
  const later = AT + 3 * HOUR;
  await post(half("Systolic", 130, later), half("Diastolic", 80, later));
  expect(
    await deleteMatching(
      { type: "BLOOD_PRESSURE_SYS", sourceEq: "APPLE_HEALTH" },
      { expectedCount: 1 },
    ),
  ).toEqual({ deleted: 2 });
  await ignore({ type: "BLOOD_PRESSURE_SYS" });
  await ignore({ type: "BLOOD_PRESSURE_DIA" });
  expect(await live()).toEqual([]);
});

it("brings back the half of a blood pressure the range names", async () => {
  await direct(AT, "BLOOD_PRESSURE_SYS", 121);
  await direct(AT, "BLOOD_PRESSURE_DIA", 79);
  expect(await post(half("Systolic", 121), half("Diastolic", 79))).toEqual([
    DUPLICATE,
    DUPLICATE,
  ]);
  await ignore({ type: "BLOOD_PRESSURE_SYS" });
  expect(await live()).toEqual([
    "APPLE_HEALTH:BLOOD_PRESSURE_SYS",
    "WITHINGS:BLOOD_PRESSURE_DIA",
  ]);
});

it("keeps the copy when the direct reading is hidden while it is being retired", async () => {
  await post(copy());
  const { lockMeasurementUser } = await import("@/lib/export/restore-lock");
  const { personDeletion } = await import("@/lib/sync/tombstone-repost");
  const { reviveRelayedCopies } =
    await import("@/lib/measurements/relayed-copies");
  let retiring: Promise<void> | undefined;
  await prisma.$transaction(
    async (tx) => {
      await lockMeasurementUser(tx, userId);
      // The provider's write finds the pair and waits for the lock.
      retiring = direct();
      await vi.waitFor(
        async () => {
          const [{ waiting }] = await prisma.$queryRaw<
            [{ waiting: number }]
          >`SELECT count(*)::int AS waiting FROM pg_locks l
              JOIN pg_database d ON d.oid = l.database
             WHERE d.datname = current_database()
               AND l.locktype = 'advisory' AND NOT l.granted`;
          expect(waiting).toBe(1);
        },
        { timeout: 15_000, interval: 20 },
      );
      // Hidden meanwhile, as an ignored range does it.
      await tx.measurement.updateMany({
        where: { userId, source: "WITHINGS" },
        data: personDeletion(),
      });
      await reviveRelayedCopies(tx, userId, "WITHINGS", [
        { type: "WEIGHT", measuredAt: new Date(AT) },
      ]);
    },
    { timeout: 30_000 },
  );
  await retiring;
  expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
});

it("stays away while a second direct row states the same reading", async () => {
  await post(copy());
  await direct();
  await direct(AT + 1_000);
  const { takeBackReadings } =
    await import("@/lib/measurements/relayed-copies");
  const rows = await prisma.measurement.findMany({
    where: { userId, source: "WITHINGS" },
    select: { id: true, type: true, measuredAt: true },
    orderBy: { measuredAt: "asc" },
  });
  await takeBackReadings(userId, "WITHINGS", rows.slice(0, 1));
  expect(await live()).toEqual(["WITHINGS:WEIGHT"]);
  // Taken back already: the same call again changes and names nothing.
  expect(await takeBackReadings(userId, "WITHINGS", rows.slice(0, 1))).toEqual({
    count: 0,
    touched: [],
  });
  await takeBackReadings(userId, "WITHINGS", rows.slice(1));
  expect(await live()).toEqual(["APPLE_HEALTH:WEIGHT"]);
});

it("brings back no copy of another maker's app", async () => {
  await post(copy("w-1", AT, { sourceBundleId: "com.example.scale" }));
  await prisma.measurement.updateMany({
    where: { userId },
    data: { deletedAt: new Date() },
  });
  await direct();
  await ignore();
  expect(await live()).toEqual([]);
});

it("counts a copy as new data the first time only", async () => {
  await direct();
  const arrived = async () =>
    (
      await prisma.healthKitTypeSync.findFirst({
        where: { userId, type: "WEIGHT" },
      })
    )?.lastNewSampleAt ?? null;
  await post(copy());
  const first = await arrived();
  expect(first).not.toBeNull();
  await post(copy());
  expect(await arrived()).toEqual(first);
  await direct(AT + 2 * HOUR);
  await post(copy("w-2", AT + 2 * HOUR));
  expect((await arrived())!.getTime()).toBeGreaterThan(first!.getTime());
});
