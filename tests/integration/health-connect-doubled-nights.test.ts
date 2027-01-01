/**
 * Migration 0745: a night 1.50 kept in two versions at once is asked for
 * again, and the phone's answer leaves the version Health Connect holds.
 *
 * The first version is written by the sync. What 1.50 did with the revised one
 * is written by hand: a stage with a new start went beside the old ones, a
 * stage that kept its start got its new length and kept its old end.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ingestHealthConnectBatch } from "@/lib/health-connect/batch";
import { personDeletion } from "@/lib/sync/tombstone-repost";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const prisma = getPrismaClient();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const EVENING = Date.parse("2026-12-10T22:00:00.000Z");
const uuid = (n: number) => `3f0f0a34-0000-4000-8000-00000000000${n}`;
/** The instant `minutes` into night `n`, one night a day. */
const at = (n: number, minutes: number) =>
  new Date(EVENING + n * DAY + minutes * MIN);

/** Stages as `[start, end, stage]`, in minutes from the start of the night. */
type Stages = ReadonlyArray<readonly [number, number, string]>;
const CODES: Record<string, number> = { CORE: 4, DEEP: 5, REM: 6 };

const FIRST: Stages = [
  [0, 60, "CORE"],
  [60, 120, "DEEP"],
  [120, 180, "REM"],
];
const MOVED: Stages = [
  [5, 65, "CORE"],
  [65, 125, "DEEP"],
  [125, 185, "REM"],
];
const MERGED: Stages = [
  [0, 120, "CORE"],
  [120, 180, "REM"],
];

let userId: string;
beforeEach(async () => {
  await truncateAllTables(prisma);
  userId = (await makeUser({ timezone: "Europe/Berlin" })).id;
  await prisma.device.create({
    data: {
      userId,
      platform: "android",
      bundleId: "dev.healthlog.sync",
      token: "t",
    },
  });
});

const send = async (n: number, stages: Stages) => {
  const out = await ingestHealthConnectBatch(
    {
      userId,
      timezone: "Europe/Berlin",
      records: [
        {
          id: uuid(n),
          type: "SleepSessionRecord",
          start: at(n, stages[0]?.[0] ?? 0).toISOString(),
          end: at(n, stages.at(-1)?.[1] ?? 180).toISOString(),
          stages: stages.map(([s, e, stage]) => ({
            start: at(n, s).toISOString(),
            end: at(n, e).toISOString(),
            stage: CODES[stage],
          })),
        },
      ],
      aggregates: [],
      deletes: [],
      leavesOut: () => false,
    } as unknown as Parameters<typeof ingestHealthConnectBatch>[0],
    prisma,
  );
  return out.results.map((r) => r.status);
};

/** A night stored hours ago. */
const first = async (n: number, stages: Stages = FIRST) => {
  await send(n, stages);
  await prisma.$executeRaw`UPDATE measurements SET created_at = created_at - interval '5 hours'`;
};

/** What 1.50 made of the revised night. */
const revisedBy150 = async (n: number, stages: Stages) => {
  for (const [start, end, stage] of stages) {
    const externalId = `hc:${uuid(n)}:${at(n, start).getTime()}`;
    const { count } = await prisma.measurement.updateMany({
      where: { userId, externalId },
      data: { value: end - start, syncVersion: { increment: 1 } },
    });
    if (count > 0) continue;
    await prisma.measurement.create({
      data: {
        userId,
        type: "SLEEP_DURATION",
        source: "HEALTH_CONNECT",
        unit: "minutes",
        value: end - start,
        measuredAt: at(n, end),
        externalId,
        sleepStage: stage as "CORE",
      },
    });
  }
};

const rowsOf = (n: number) =>
  prisma.measurement.findMany({
    where: {
      userId,
      measuredAt: { gt: at(n, -60), lt: at(n, 600) },
    },
    orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
  });
const live = async (n: number) =>
  (await rowsOf(n))
    .filter((r) => r.deletedAt === null)
    .map((r) => {
      const end = (r.measuredAt.getTime() - at(n, 0).getTime()) / MIN;
      return [end - r.value, end, r.sleepStage];
    });
const minutes = async (n: number) =>
  (await live(n)).reduce((sum, [s, e]) => sum + Number(e) - Number(s), 0);
const remove = (n: number, sleepStage?: "CORE" | "DEEP" | "REM") =>
  prisma.measurement.updateMany({
    where: {
      userId,
      deletedAt: null,
      externalId: { startsWith: `hc:${uuid(n)}` },
      ...(sleepStage && { sleepStage }),
    },
    data: { ...personDeletion(), syncVersion: { increment: 1 } },
  });

const migrate = () =>
  prisma.$executeRawUnsafe(
    readFileSync(
      "prisma/migrations/0745_reread_doubled_nights/migration.sql",
      "utf8",
    ).replace(/^SET LOCAL.*$/m, ""),
  );
const requests = () =>
  prisma.healthConnectReread.findMany({ where: { userId } });
const ask = (askedAt: Date, fromAt: Date | null) =>
  prisma.healthConnectReread.create({
    data: { userId, kind: "SleepSessionRecord", askedAt, fromAt },
  });

describe("a night 1.50 kept in two versions", () => {
  it.each([
    ["every start moved", MOVED, 360],
    ["two stages joined into one", MERGED, 240],
  ])("reads as revised again: %s", async (_name, revised, doubled) => {
    await first(1);
    await revisedBy150(1, revised);
    expect(await minutes(1)).toBe(doubled);

    const before = await rowsOf(1);
    await migrate();
    expect(await rowsOf(1)).toEqual(before);
    expect(await requests()).toMatchObject([
      { kind: "SleepSessionRecord", fromAt: at(0, FIRST[0]![1]) },
    ]);

    await send(1, revised);
    expect(await live(1)).toEqual(revised);
  });

  it("reads as revised again when its first version had no stages", async () => {
    await first(1, []);
    await revisedBy150(1, FIRST);
    expect(await minutes(1)).toBe(360);
    await migrate();
    expect(await requests()).toHaveLength(1);
    await send(1, FIRST);
    expect(await live(1)).toEqual(FIRST);
  });

  it("stays as it is when the phone may not read that far back", async () => {
    for (const n of [1, 2]) {
      await first(n);
      await revisedBy150(n, MOVED);
    }
    const older = await rowsOf(1);
    await migrate();
    expect((await requests())[0]!.fromAt).toEqual(at(0, 60));
    await send(2, MOVED);
    expect(await rowsOf(1)).toEqual(older);
    expect(await live(2)).toEqual(MOVED);
  });
});

describe("what is not asked for", () => {
  it("nights in one version, with stages or without", async () => {
    await first(1);
    await first(2, []);
    await migrate();
    expect(await requests()).toEqual([]);
  });

  it("an account without an Android phone", async () => {
    await first(1);
    await revisedBy150(1, MOVED);
    await prisma.device.updateMany({ data: { platform: "ios" } });
    await migrate();
    expect(await requests()).toEqual([]);
  });

  it("the same nights a second time", async () => {
    await first(1);
    await revisedBy150(1, MOVED);
    await migrate();
    const request = await requests();
    await migrate();
    expect(await requests()).toEqual(request);
  });
});

describe("beside a request that is there already", () => {
  const LONG_AGO = new Date(Date.now() - 2 * DAY);
  beforeEach(async () => {
    await first(1);
    await revisedBy150(1, MOVED);
  });

  it("reaches further back than one from a later day", async () => {
    await ask(new Date(Date.now() + MIN), at(5, 0));
    await migrate();
    const [request] = await requests();
    expect(request!.fromAt).toEqual(at(0, 60));
    expect(request!.askedAt.getTime()).toBeLessThan(Date.now() + 1000);
  });

  it.each([
    ["the whole history", null],
    ["an earlier day", at(-9, 0)],
  ])("leaves one for %s as it is", async (_name, from) => {
    await ask(new Date(Date.now() + MIN), from);
    const before = await requests();
    await migrate();
    expect(await requests()).toEqual(before);
  });

  it.each([
    ["the whole history", null],
    ["an earlier day", at(-9, 0)],
  ])("asks anew after one from before the night: %s", async (_name, from) => {
    await ask(LONG_AGO, from);
    await migrate();
    const [request] = await requests();
    expect(request!.fromAt).toEqual(from);
    expect(request!.askedAt.getTime()).toBeGreaterThan(LONG_AGO.getTime());
  });
});

describe("what a person deleted stays deleted", () => {
  /** A doubled night beside it is what makes the phone read again. */
  beforeEach(async () => {
    await first(1);
    await revisedBy150(1, MOVED);
  });

  it.each([
    ["as it was", FIRST],
    ["with every start moved", MOVED],
  ])("a whole night, sent %s", async (_name, again) => {
    await first(2);
    await remove(2);
    await migrate();
    expect(await requests()).toHaveLength(1);
    await send(1, MOVED);
    expect(await send(2, again)).toEqual(["skipped"]);
    expect(await live(1)).toEqual(MOVED);
    expect(await live(2)).toEqual([]);
  });

  it("the doubled night itself", async () => {
    await remove(1);
    await migrate();
    expect(await requests()).toEqual([]);
    await send(1, MOVED);
    expect(await live(1)).toEqual([]);
  });

  it("one stage of a night", async () => {
    await first(2);
    await remove(2, "DEEP");
    await migrate();
    await send(2, FIRST);
    expect(await live(2)).toEqual([FIRST[0], FIRST[2]]);
  });

  it("the old version, taken out by hand", async () => {
    await prisma.measurement.updateMany({
      where: { measuredAt: { in: FIRST.map(([, end]) => at(1, end)) } },
      data: { ...personDeletion(), syncVersion: { increment: 1 } },
    });
    await migrate();
    await send(1, MOVED);
    expect(await live(1)).toEqual(MOVED);
  });

  it("one stage of both versions", async () => {
    await remove(1, "DEEP");
    await migrate();
    await send(1, MOVED);
    expect(await live(1)).toEqual([MOVED[0], MOVED[2]]);
  });
});
