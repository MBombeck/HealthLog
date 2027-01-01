/**
 * Migrations 0732, 0738 and 0743: what 1.50 lost to a record revised in one
 * batch comes back, what a person deleted does not (#2358).
 *
 * The rows are written by the sync and deleted by the real routes, then
 * brought to what 1.50 left behind: no mark of who deleted them, and the
 * record id still on them.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DELETE } from "@/app/api/measurements/[id]/route";
import { POST as bulkDelete } from "@/app/api/measurements/bulk-delete/route";
import { POST as deleteMatching } from "@/app/api/measurements/delete-matching/route";
import { auditLog } from "@/lib/auth/audit";
import { ingestHealthConnectBatch } from "@/lib/health-connect/batch";
import { personDeletion } from "@/lib/sync/tombstone-repost";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser, type SessionFixture } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const prisma = getPrismaClient();
const NIGHT = Date.parse("2026-12-20T22:00:00.000Z");
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const at = (minutes: number) => new Date(NIGHT + minutes * MIN).toISOString();
const uuid = (n: number) => `3f0f0a34-0000-4000-8000-00000000000${n}`;

type Stages = ReadonlyArray<readonly [number, number, number]>;
const LIGHT = 4;
const DEEP = 5;
const REM = 6;

const night = (stages: Stages) => ({
  id: uuid(1),
  type: "SleepSessionRecord",
  start: at(stages[0]![0]),
  end: at(stages.at(-1)![1]),
  stages: stages.map(([s, e, stage]) => ({ start: at(s), end: at(e), stage })),
});
const FIRST = night([
  [0, 60, LIGHT],
  [60, 120, DEEP],
  [120, 180, REM],
]);
const SAME_COUNT = night([
  [0, 50, LIGHT],
  [60, 110, DEEP],
  [120, 170, REM],
]);
const MOVED = night([
  [1, 61, LIGHT],
  [61, 121, DEEP],
  [121, 181, REM],
]);
const GAINED = night([
  [0, 60, LIGHT],
  [60, 120, DEEP],
  [120, 180, REM],
  [180, 240, LIGHT],
]);

const reading = (n: number, type: string, fields: object) => ({
  id: uuid(n),
  type,
  time: at(400),
  fields,
});
const pulse = (bpm: number) =>
  reading(2, "RestingHeartRateRecord", { beats_per_minute: bpm });
const hrv = (ms: number) =>
  reading(3, "HeartRateVariabilityRmssdRecord", {
    heart_rate_variability_millis: ms,
  });
const weight = (kg: number) =>
  reading(4, "WeightRecord", { weight: kg * 1000 });
const pressure = (sys: number, dia: number) =>
  reading(5, "BloodPressureRecord", { systolic: sys, diastolic: dia });

let userId: string;
let auth: SessionFixture;
beforeEach(async () => {
  await truncateAllTables(prisma);
  const user = await makeUser({ timezone: "Europe/Berlin" });
  userId = user.id;
  auth = await makeSession(user);
  await prisma.device.create({
    data: {
      userId,
      platform: "android",
      bundleId: "dev.healthlog.sync",
      token: "t",
    },
  });
  // The pairing, a day before anything here: the log reaches back to it.
  await auditLog("health_connect.pair", { userId });
  await prisma.auditLog.updateMany({
    data: { createdAt: new Date(Date.now() - DAY) },
  });
});

const ingest = async (records: unknown[], deletes: string[]) => {
  const out = await ingestHealthConnectBatch(
    {
      userId,
      timezone: "Europe/Berlin",
      records,
      aggregates: [],
      deletes,
      leavesOut: () => false,
    } as unknown as Parameters<typeof ingestHealthConnectBatch>[0],
    prisma,
  );
  return out.results.map((r) => r.status);
};
const send = (...records: unknown[]) => ingest(records, []);

/** The rows as they stand were written hours ago. */
const hoursLater = () =>
  prisma.$executeRaw`UPDATE measurements SET created_at = created_at - interval '5 hours'`;

/**
 * What 1.50 did with a night whose stages start where they did: the minutes
 * of each row changed in place. (A single reading still changes that way.)
 */
const oldUpdate = (id: string, minutes: number) =>
  prisma.measurement.updateMany({
    where: { userId, externalId: { startsWith: `hc:${id}:` } },
    data: { value: minutes, syncVersion: { increment: 1 } },
  });

/** What 1.50 did last in a batch for the record ids the phone named. */
const oldDelete = (...ids: string[]) =>
  prisma.measurement.updateMany({
    where: {
      userId,
      deletedAt: null,
      OR: ids.map((id) => ({ externalId: { startsWith: `hc:${id}` } })),
    },
    data: { deletedAt: new Date(), syncVersion: { increment: 1 } },
  });

/** 1.50 did not say who deleted a row. */
const unmarked = () =>
  prisma.$executeRaw`UPDATE measurements SET deleted_by_person_at = NULL`;

const migrate = (name: string) =>
  prisma.$executeRawUnsafe(
    readFileSync(`prisma/migrations/${name}/migration.sql`, "utf8").replace(
      /^SET LOCAL.*$/m,
      "",
    ),
  );
const STAMP = "0732_stamp_deletions_by_a_person";
const RESENT = "0738_reread_resent_records";
const IN_PLACE = "0743_reread_records_lost_in_place";
/** A host coming from 1.50: the three in the order of their names. */
const upgrade = async () => {
  for (const name of [STAMP, RESENT, IN_PLACE].sort()) await migrate(name);
};
/** A host that ran 0738 first, on an image without the other two. */
const upgradeLate = async () => {
  await migrate(RESENT);
  await migrate(STAMP);
  await migrate(IN_PLACE);
};

const live = async () =>
  (
    await prisma.measurement.findMany({
      where: { userId, deletedAt: null },
      orderBy: [{ measuredAt: "asc" }, { type: "asc" }],
    })
  ).map((r) => r.value);
const asked = async () =>
  (
    await prisma.healthConnectReread.findMany({
      where: { userId },
      orderBy: { kind: "asc" },
    })
  ).map((r) => r.kind);
const stored = () =>
  prisma.measurement.findMany({ where: { userId }, orderBy: { id: "asc" } });
/** The rows without the stamp, which is all 0732 may change. */
const unstamped = async () =>
  (await stored()).map((row) => ({ ...row, deletedByPersonAt: null }));
const idOf = async (type: string) =>
  (await prisma.measurement.findFirstOrThrow({ where: { type } as never })).id;

describe("what a batch updated and deleted", () => {
  it("comes back: a night with the same number of stages", async () => {
    await send(FIRST);
    await hoursLater();
    await oldUpdate(uuid(1), 50);
    await oldDelete(uuid(1));
    expect(await send(SAME_COUNT)).toEqual(["skipped"]);

    await upgrade();
    expect(await asked()).toEqual(["SleepSessionRecord"]);
    expect(await live()).toEqual([]);
    await send(SAME_COUNT);
    expect(await live()).toEqual([50, 50, 50]);
  });

  it("comes back: resting pulse, HRV, weight and a blood pressure", async () => {
    await send(pulse(60), hrv(40), weight(80), pressure(128, 82));
    await hoursLater();
    const revised = [pulse(58), hrv(44), weight(79), pressure(126, 80)];
    await send(...revised);
    await oldDelete(uuid(2), uuid(3), uuid(4), uuid(5));
    expect(new Set(await send(...revised))).toEqual(new Set(["skipped"]));

    await upgrade();
    expect(await asked()).toEqual([
      "BloodPressureRecord",
      "HeartRateVariabilityRmssdRecord",
      "RestingHeartRateRecord",
      "WeightRecord",
    ]);
    await send(...revised);
    expect((await live()).sort()).toEqual([126, 44, 58, 79, 80]);
  });

  it("comes back: a night that gained a stage, by this file alone too", async () => {
    await send(FIRST);
    await hoursLater();
    await send(GAINED);
    await oldDelete(uuid(1));
    await migrate(IN_PLACE);
    await send(GAINED);
    expect(await live()).toEqual([60, 60, 60, 60]);
  });

  it("comes back on a host that ran 0738 first", async () => {
    await send(hrv(40));
    await hoursLater();
    await send(hrv(44));
    await migrate(RESENT);
    await oldDelete(uuid(3));
    await upgradeLate();
    await send(hrv(44));
    expect(await live()).toEqual([44]);
  });

  it("is asked for once, also behind 0738", async () => {
    await send(FIRST);
    await hoursLater();
    await oldUpdate(uuid(1), 50);
    await oldDelete(uuid(1));
    await upgrade();
    const rows = await stored();
    const request = await prisma.healthConnectReread.findMany();
    // From the day before the first stage.
    expect(request[0]!.fromAt!.getTime()).toBe(
      Math.min(...rows.map((r) => r.measuredAt.getTime())) - DAY,
    );
    await upgrade();
    expect(await stored()).toEqual(rows);
    expect(await prisma.healthConnectReread.findMany()).toEqual(request);
  });

  it("stays away when Health Connect holds it no longer", async () => {
    await send(FIRST);
    await hoursLater();
    await oldDelete(uuid(1));
    await upgrade();
    // The phone reads the kind again and finds nothing of it to send.
    expect(await asked()).toEqual(["SleepSessionRecord"]);
    expect(await live()).toEqual([]);
  });

  it("asks no phone where the account has none", async () => {
    await prisma.device.deleteMany();
    await send(hrv(40));
    await hoursLater();
    await oldDelete(uuid(3));
    await upgrade();
    expect(await asked()).toEqual([]);
  });
});

describe("what a person deleted stays deleted", () => {
  const everything = [FIRST, pulse(60), hrv(40), weight(80), pressure(128, 82)];
  /** Nothing is asked for, and a revised resend changes nothing. */
  const staysDeleted = async (...revised: unknown[]) => {
    await unmarked();
    const before = await stored();
    expect(before.length).toBeGreaterThan(0);
    await upgrade();
    expect(await unstamped()).toEqual(before);
    for (const row of await stored())
      expect(row.deletedByPersonAt).toEqual(row.deletedAt);
    expect(await asked()).toEqual([]);
    await send(...revised);
    expect(await live()).toEqual([]);
  };
  const several = async () => {
    const res = await callRoute(bulkDelete, {
      method: "POST",
      route: "/api/measurements/bulk-delete",
      body: { ids: (await stored()).map((r) => r.id) },
      auth,
    });
    expect(res.status).toBe(200);
  };
  const remove = async (id: string) => {
    const res = await callRoute(DELETE, {
      method: "DELETE",
      route: "/api/measurements/{id}",
      params: { id },
      auth,
    });
    expect(res.status).toBe(200);
  };
  const one = async (type: string) => remove(await idOf(type));

  it("one reading at a time, and a blood pressure by one half", async () => {
    await send(...everything.slice(1));
    await hoursLater();
    for (const type of [
      "RESTING_HEART_RATE",
      "HRV_RMSSD",
      "WEIGHT",
      "BLOOD_PRESSURE_SYS",
    ])
      await one(type);
    await staysDeleted(pulse(58), hrv(44), weight(79), pressure(126, 80));
  });

  it("several at once", async () => {
    await send(...everything);
    await hoursLater();
    await several();
    await staysDeleted(
      SAME_COUNT,
      pulse(58),
      hrv(44),
      weight(79),
      pressure(126, 80),
    );
  });

  it("all that match, by the mark this path always set", async () => {
    await send(weight(80));
    await hoursLater();
    const res = await callRoute(deleteMatching, {
      method: "POST",
      route: "/api/measurements/delete-matching",
      body: { type: "WEIGHT", expectedCount: 1 },
      auth,
    });
    expect(res.status).toBe(200);
    const before = await stored();
    await upgrade();
    expect(await stored()).toEqual(before);
    expect(await asked()).toEqual([]);
  });

  it("when the old app sends it again, revised and deleted in one batch", async () => {
    await send(hrv(40));
    await hoursLater();
    await one("HRV_RMSSD");
    await unmarked();
    expect(await send(hrv(44))).toEqual(["skipped"]);
    expect((await oldDelete(uuid(3))).count).toBe(0);
    await staysDeleted(hrv(44));
  });

  it("seconds after it arrived, one or several", async () => {
    await send(hrv(40));
    await one("HRV_RMSSD");
    await staysDeleted(hrv(40));
    await send(weight(80), pressure(128, 82));
    await several();
    await staysDeleted(weight(80), pressure(128, 82));
  });

  it("a whole night, sent again with one more stage or with every start moved", async () => {
    await send(FIRST);
    await hoursLater();
    await several();
    await unmarked();
    // The lost batch comes hours later, far from the person's audit row.
    await prisma.$executeRaw`UPDATE measurements SET created_at = created_at - interval '3 hours', deleted_at = deleted_at - interval '3 hours'`;
    await prisma.$executeRaw`UPDATE audit_logs SET created_at = created_at - interval '3 hours'`;
    // 1.50 wrote the stage that is new, this release keeps it out.
    expect(await send(GAINED)).toEqual(["skipped"]);
    await prisma.measurement.create({
      data: {
        userId,
        type: "SLEEP_DURATION",
        source: "HEALTH_CONNECT",
        unit: "minutes",
        value: 60,
        measuredAt: at(240),
        externalId: `hc:${uuid(1)}:${NIGHT + 180 * MIN}`,
        sleepStage: "CORE",
      },
    });
    await oldDelete(uuid(1));
    await staysDeleted(GAINED);
    expect(await send(MOVED)).toEqual(["skipped"]);
    expect(await live()).toEqual([]);
  });

  it("one stage of a night, while the others come back", async () => {
    await send(FIRST);
    await hoursLater();
    const deep = await prisma.measurement.findFirstOrThrow({
      where: { sleepStage: "DEEP" },
    });
    await remove(deep.id);
    await unmarked();
    await oldDelete(uuid(1));
    await upgrade();
    await send(FIRST);
    expect(
      (await stored())
        .filter((r) => r.deletedAt === null)
        .map((r) => r.sleepStage)
        .sort(),
    ).toEqual(["CORE", "REM"]);
  });

  it("when a sync deletes another reading in the same minutes", async () => {
    await send(hrv(40), weight(80));
    await hoursLater();
    // The single delete names its reading, so the other one can come back.
    await one("HRV_RMSSD");
    await oldDelete(uuid(4));
    await unmarked();
    await upgrade();
    expect(await asked()).toEqual(["WeightRecord"]);
    await send(hrv(44), weight(79));
    expect(await live()).toEqual([79]);
  });

  it("but several at once name none, so the other one stays away too", async () => {
    await send(hrv(40));
    await hoursLater();
    await several();
    await send(weight(80));
    await hoursLater();
    await oldDelete(uuid(4));
    await staysDeleted(hrv(44), weight(79));
  });

  it("taken back on a host that ran 0738 first, unless a phone sent it since", async () => {
    await send(hrv(40), weight(80));
    await one("HRV_RMSSD");
    await one("WEIGHT");
    await unmarked();
    await migrate(RESENT);
    expect(await send(weight(80))).toEqual(["inserted"]);
    await upgradeLate();
    await send(hrv(40));
    expect(await live()).toEqual([80]);
  });
});

describe("a night deleted whole on this release", () => {
  const remove = (where: object = {}) =>
    prisma.measurement.updateMany({
      where: { userId, deletedAt: null, ...where },
      data: { ...personDeletion(), syncVersion: { increment: 1 } },
    });
  const revise = (...records: unknown[]) => ingest(records, [uuid(1)]);

  it("stays away when its stages move", async () => {
    await send(FIRST);
    await remove();
    expect(await send(MOVED)).toEqual(["skipped"]);
    expect(await revise(MOVED)).toContain("skipped");
    expect(await live()).toEqual([]);
  });

  it("stays away when it was deleted stage by stage", async () => {
    await send(FIRST);
    for (const sleepStage of ["CORE", "DEEP", "REM"])
      await remove({ sleepStage });
    await revise(MOVED);
    expect(await live()).toEqual([]);
  });

  it("comes back but for the stage deleted alone, also over two batches", async () => {
    await send(FIRST);
    await remove({ sleepStage: "DEEP" });
    await revise(FIRST);
    expect(await live()).toEqual([60, 60]);
    await ingest([], [uuid(1)]);
    expect(await live()).toEqual([]);
    await send(FIRST);
    expect(await live()).toEqual([60, 60]);
  });
});

describe("where the log says nothing, the row stays as it is", () => {
  const lostAndMigrated = async () => {
    const before = await stored();
    await upgrade();
    expect(await unstamped()).toEqual(before);
    expect(await asked()).toEqual([]);
  };
  const lost = async () => {
    await send(hrv(40));
    await hoursLater();
    await oldDelete(uuid(3));
  };

  it("the log begins after the deletion", async () => {
    await lost();
    await prisma.auditLog.updateMany({
      data: { createdAt: new Date(Date.now() + MIN) },
    });
    await lostAndMigrated();
  });

  it("the account was restored from a backup since", async () => {
    await lost();
    await auditLog("admin.backups.restore.start", {
      userId: (await makeUser()).id,
      details: { backupId: "b", ownerId: userId },
    });
    await lostAndMigrated();
  });

  it("a fold took the sample, not a sync", async () => {
    await send(hrv(40));
    await hoursLater();
    await prisma.measurement.updateMany({ data: { deletedAt: new Date() } });
    await lostAndMigrated();
  });
});
