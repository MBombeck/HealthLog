/**
 * A record Health Connect reports deleted and written again (#2358).
 *
 * An app that revises a record (a sleep session, a heart-rate series) deletes
 * it and inserts it under the same record id, and one page of the phone's
 * change log carries both. The revised record is the one that stands. What
 * the person deleted in HealthLog stays deleted.
 */
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PUT } from "@/app/api/measurements/[id]/route";
import { ingestHealthConnectBatch } from "@/lib/health-connect/batch";
import { personDeletion } from "@/lib/sync/tombstone-repost";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const ID = "3f0f0a34-0000-4000-8000-000000000001";
const NIGHT = Date.parse("2026-12-20T22:00:00.000Z");
const MIN = 60_000;
const at = (minutes: number) => new Date(NIGHT + minutes * MIN).toISOString();

/** Stages as `[start, end, stage]`, in minutes from the start of the night. */
type Stages = ReadonlyArray<readonly [number, number, number]>;
const LIGHT = 4;
const DEEP = 5;
const REM = 6;

const session = (stages: Stages, id = ID) => ({
  id,
  type: "SleepSessionRecord",
  start: at(stages[0]![0]),
  end: at(stages.at(-1)![1]),
  stages: stages.map(([s, e, stage]) => ({ start: at(s), end: at(e), stage })),
});

const pulse = (values: ReadonlyArray<readonly [number, number]>) => ({
  id: ID,
  type: "HeartRateRecord",
  start: at(values[0]![0]),
  end: at(values.at(-1)![0] + 1),
  samples: values.map(([m, bpm]) => ({ time: at(m), bpm })),
});

const hrv = (minute: number, ms: number) => ({
  id: ID,
  type: "HeartRateVariabilityRmssdRecord",
  time: at(minute),
  fields: { heart_rate_variability_millis: ms },
});

let userId: string;
beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  userId = (await makeUser({ timezone: "Europe/Berlin" })).id;
});

const send = (records: unknown[], deletes: string[] = []) =>
  ingestHealthConnectBatch(
    {
      userId,
      timezone: "Europe/Berlin",
      records,
      aggregates: [],
      deletes,
      leavesOut: () => false,
    } as unknown as Parameters<typeof ingestHealthConnectBatch>[0],
    getPrismaClient(),
  );

/** The live rows as `[start, end, stage]`, or `[minute, value]` without one. */
async function live() {
  const rows = await getPrismaClient().measurement.findMany({
    where: { userId, deletedAt: null },
    orderBy: { measuredAt: "asc" },
  });
  return rows.map((r) => {
    const end = (r.measuredAt.getTime() - NIGHT) / MIN;
    return r.sleepStage ? [end - r.value, end, r.sleepStage] : [end, r.value];
  });
}

const FIRST: Stages = [
  [0, 60, LIGHT],
  [60, 120, DEEP],
  [120, 180, REM],
];
const FIRST_ROWS = [
  [0, 60, "CORE"],
  [60, 120, "DEEP"],
  [120, 180, "REM"],
];

describe("a sleep session deleted and written again", () => {
  it.each<[string, Stages, unknown[]]>([
    ["the same night", FIRST, FIRST_ROWS],
    [
      "every boundary moved",
      [
        [1, 61, LIGHT],
        [61, 121, DEEP],
        [121, 181, REM],
      ],
      [
        [1, 61, "CORE"],
        [61, 121, "DEEP"],
        [121, 181, "REM"],
      ],
    ],
    [
      "starts moved, ends kept",
      [
        [2, 60, LIGHT],
        [62, 120, DEEP],
        [122, 180, REM],
      ],
      [
        [2, 60, "CORE"],
        [62, 120, "DEEP"],
        [122, 180, "REM"],
      ],
    ],
    [
      "ends moved, starts kept",
      [
        [0, 50, LIGHT],
        [60, 110, DEEP],
        [120, 170, REM],
      ],
      [
        [0, 50, "CORE"],
        [60, 110, "DEEP"],
        [120, 170, "REM"],
      ],
    ],
    [
      "a stage renamed and one gone",
      [
        [0, 60, LIGHT],
        [60, 180, REM],
      ],
      [
        [0, 60, "CORE"],
        [60, 180, "REM"],
      ],
    ],
  ])("stands as revised: %s", async (_name, revised, rows) => {
    await send([session(FIRST)]);
    expect(await live()).toEqual(FIRST_ROWS);

    const out = await send([session(revised)], [ID]);
    expect(await live()).toEqual(rows);
    expect(out.rejected).toBe(0);

    // The same page sent again changes nothing.
    await send([session(revised)], [ID]);
    expect(await live()).toEqual(rows);

    // Split over two batches: the deletion first, then the record.
    await send([], [ID]);
    expect(await live()).toEqual([]);
    await send([session(revised)]);
    expect(await live()).toEqual(rows);
  });

  it("stands as revised when only the change was reported", async () => {
    await send([session(FIRST)]);
    await send([
      session([
        [1, 60, LIGHT],
        [60, 110, DEEP],
        [110, 180, REM],
      ]),
    ]);
    expect(await live()).toEqual([
      [1, 60, "CORE"],
      [60, 110, "DEEP"],
      [110, 180, "REM"],
    ]);
  });

  it("drops the note of the version before", async () => {
    await send([{ ...session(FIRST), notes: "slept badly" }]);
    const noted = { userId, notesEncrypted: { not: null } };
    expect(await getPrismaClient().measurement.count({ where: noted })).toBe(1);
    await send([{ ...session(FIRST), notes: null }], [ID]);
    expect(await getPrismaClient().measurement.count({ where: noted })).toBe(0);
    expect(await live()).toEqual(FIRST_ROWS);
  });

  it("keeps another record's rows", async () => {
    const other = "3f0f0a34-0000-4000-8000-000000000002";
    await send([session(FIRST), session([[300, 360, LIGHT]], other)]);
    await send([session([[0, 90, LIGHT]])], [ID]);
    expect(await live()).toEqual([
      [0, 90, "CORE"],
      [300, 360, "CORE"],
    ]);
  });

  it("leaves a stage the person deleted deleted", async () => {
    await send([session(FIRST)]);
    await getPrismaClient().measurement.updateMany({
      where: { userId, sleepStage: "DEEP" },
      data: personDeletion(),
    });
    await send([session(FIRST)], [ID]);
    expect(await live()).toEqual([FIRST_ROWS[0], FIRST_ROWS[2]]);
  });
});

describe("a sleep session sent again after a person changed it", () => {
  const MOVED: Stages = [
    [5, 65, LIGHT],
    [65, 125, DEEP],
    [125, 185, REM],
  ];
  const MOVED_ROWS = [
    [5, 65, "CORE"],
    [65, 125, "DEEP"],
    [125, 185, "REM"],
  ];
  const ends = (stages: Stages) => stages.map(([, end]) => new Date(at(end)));
  const edit = async (id: string, body: object) => {
    const user = await getPrismaClient().user.findUniqueOrThrow({
      where: { id: userId },
    });
    const answer = await callRoute(PUT, {
      method: "PUT",
      route: "/api/measurements/{id}",
      params: { id },
      body,
      auth: await makeSession(user),
    });
    return answer.status;
  };
  const stage = (sleepStage: "DEEP") =>
    getPrismaClient().measurement.findFirstOrThrow({
      where: { userId, sleepStage },
    });

  /** The night in both versions, as 1.50 kept it. */
  const doubled = async () => {
    await send([session(FIRST)]);
    for (const [start, end, sleepStage] of MOVED_ROWS) {
      await getPrismaClient().measurement.create({
        data: {
          userId,
          type: "SLEEP_DURATION",
          source: "HEALTH_CONNECT",
          unit: "minutes",
          value: Number(end) - Number(start),
          measuredAt: at(Number(end)),
          externalId: `hc:${ID}:${NIGHT + Number(start) * MIN}`,
          sleepStage: sleepStage as "CORE",
        },
      });
    }
  };
  const removeEndingAt = (stages: Stages) =>
    getPrismaClient().measurement.updateMany({
      where: { userId, measuredAt: { in: ends(stages) } },
      data: personDeletion(),
    });

  it.each<[string, Stages, unknown[], Stages]>([
    ["the version it sends", MOVED, FIRST_ROWS, MOVED],
    [
      "stages with the same ends",
      FIRST,
      MOVED_ROWS,
      FIRST.map(([s, e, kind]) => [s + 2, e, kind] as const),
    ],
  ])(
    "is not emptied where the person took out %s",
    async (_name, removed, shown, again) => {
      await doubled();
      await removeEndingAt(removed);
      await send([session(again)]);
      expect(await live()).toEqual(shown);
      await send([session(again)], [ID]);
      expect(await live()).toEqual(shown);
    },
  );

  it("reads as sent where the person took out the other version", async () => {
    await doubled();
    await removeEndingAt(FIRST);
    await send([session(MOVED)]);
    expect(await live()).toEqual(MOVED_ROWS);
  });

  it("keeps the time and the note a person gave a stage", async () => {
    await send([session(FIRST)]);
    const { id } = await stage("DEEP");
    expect(await edit(id, { measuredAt: at(110), notes: "woke up" })).toBe(200);
    await send([session(FIRST)]);
    await send([session([FIRST[0]!, FIRST[1]!, [125, 185, REM]])]);
    expect(await live()).toEqual([
      [0, 60, "CORE"],
      [50, 110, "DEEP"],
      [125, 185, "REM"],
    ]);
    expect((await stage("DEEP")).notesEncrypted).not.toBeNull();
  });

  it("lets a corrected stage go once the night no longer has it", async () => {
    await send([session(FIRST)]);
    await edit((await stage("DEEP")).id, { measuredAt: at(110) });
    await send([
      session([
        [0, 120, LIGHT],
        [120, 180, REM],
      ]),
    ]);
    expect(await live()).toEqual([
      [0, 120, "CORE"],
      [120, 180, "REM"],
    ]);
  });
});

describe("readings deleted and written again", () => {
  it("keeps a revised heart-rate series", async () => {
    await send([
      pulse([
        [0, 60],
        [1, 61],
        [2, 62],
      ]),
    ]);
    await send(
      [
        pulse([
          [1, 71],
          [2, 62],
          [3, 73],
        ]),
      ],
      [ID],
    );
    expect(await live()).toEqual([
      [1, 71],
      [2, 62],
      [3, 73],
    ]);
  });

  it("keeps a revised single reading, at its new time", async () => {
    await send([hrv(5, 40)]);
    await send([hrv(6, 44)], [ID]);
    expect(await live()).toEqual([[6, 44]]);
  });

  it("takes out what is only deleted, and moves its row on for the phones", async () => {
    await send([hrv(5, 40)]);
    const before = await getPrismaClient().measurement.findFirstOrThrow();
    const out = await send([], [ID]);
    expect(out.results).toEqual([
      { kind: "delete", index: 0, status: "deleted" },
    ]);
    expect(await live()).toEqual([]);
    await send([hrv(5, 41)]);
    const after = await getPrismaClient().measurement.findFirstOrThrow({
      where: { deletedAt: null },
    });
    // The same row, live again: a client that saw it go sees it come back.
    expect(after.id).toBe(before.id);
    expect(after.syncVersion).toBeGreaterThan(before.syncVersion);
    expect(after.value).toBe(41);
  });
});

describe("other records deleted and written again", () => {
  // A meal and a period day come back on their own row, a workout as a new one.
  const sentTwice = async (
    first: unknown,
    revised: unknown,
    status: "inserted" | "updated",
  ) => {
    await getPrismaClient().user.update({
      where: { id: userId },
      data: {
        gender: "FEMALE",
        modulePreferencesJson: { nutrients: true, cycle: true },
      },
    });
    await send([first]);
    const out = await send([revised], [ID]);
    expect(
      out.results.filter((r) => r.kind === "record").map((r) => r.status),
    ).toEqual([status]);
  };

  it("keeps a revised workout", async () => {
    const run = (minutes: number) => ({
      id: ID,
      type: "ExerciseSessionRecord",
      start: at(0),
      end: at(minutes),
      exerciseType: 56,
    });
    await sentTwice(run(30), run(45), "inserted");
    const rows = await getPrismaClient().workout.findMany({
      where: { userId },
    });
    expect(rows.map((r) => r.endedAt?.toISOString())).toEqual([at(45)]);
  });

  it("keeps a revised meal and its day's total", async () => {
    const meal = (kcal: number) => ({
      id: ID,
      type: "NutritionRecord",
      start: at(0),
      end: at(10),
      mealType: 1,
      fields: { energy: kcal * 1000 },
    });
    await sentTwice(meal(300), meal(450), "updated");
    const days = await getPrismaClient().nutrientIntakeDay.findMany({
      where: { userId, nutrient: "energy" },
    });
    expect(days.map((d) => d.amount)).toEqual([450]);
  });

  it("keeps a revised period day", async () => {
    const flow = (level: number) => ({
      id: ID,
      type: "MenstruationFlowRecord",
      time: "2026-12-20T08:00:00Z",
      zoneOffsetSeconds: 3600,
      flow: level,
    });
    await sentTwice(flow(3), flow(1), "updated");
    const days = await getPrismaClient().cycleDayLog.findMany({
      where: { userId, deletedAt: null },
    });
    expect(days.map((d) => [d.date, d.flow])).toEqual([
      ["2026-12-20", "LIGHT"],
    ]);
  });
});

describe("migration 0738", () => {
  const run = () =>
    getPrismaClient().$executeRawUnsafe(
      readFileSync(
        "prisma/migrations/0738_reread_resent_records/migration.sql",
        "utf8",
      ).replace(/^SET LOCAL.*$/m, ""),
    );
  const row = (
    minute: number,
    created: number,
    deleted: number | null,
    extra: object = {},
  ) => ({
    userId,
    type: "HRV_RMSSD" as const,
    value: 40,
    unit: "ms",
    source: "HEALTH_CONNECT" as const,
    measuredAt: new Date(at(minute)),
    externalId: `hc:${ID}:${minute}`,
    createdAt: new Date(created),
    deletedAt: deleted === null ? null : new Date(deleted),
    ...extra,
  });
  const asked = () =>
    getPrismaClient().healthConnectReread.findMany({ where: { userId } });

  it("asks again for what one batch wrote and deleted, once", async () => {
    const prisma = getPrismaClient();
    await prisma.device.create({
      data: {
        userId,
        platform: "android",
        bundleId: "dev.healthlog.sync",
        token: "t",
      } as never,
    });
    const lost = Date.parse("2026-12-21T06:00:00.042Z");
    const later = Date.parse("2026-12-22T06:00:00.000Z");
    await prisma.measurement.createMany({
      data: [
        row(1, lost - 42, lost),
        // The version before it, taken back by the same report.
        row(2, lost - 3_600_000, lost),
        // Deleted on its own later: not known to be the source's doing.
        row(3, lost - 3_600_000, later),
        // Deleted by the person, at whatever time.
        row(4, lost - 42, lost, { deletedByPersonAt: new Date(lost) }),
        row(5, lost - 42, null),
      ],
    });
    await run();
    const rows = await prisma.measurement.findMany({
      where: { userId },
      orderBy: { measuredAt: "asc" },
    });
    expect(rows.map((r) => r.externalId === null)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
    const [request, ...more] = await asked();
    expect(more).toEqual([]);
    expect(request).toMatchObject({
      kind: "HeartRateVariabilityRmssdRecord",
      fromAt: new Date(NIGHT + MIN - 86_400_000),
    });
    await run();
    expect(await asked()).toEqual([request]);

    // The phone reads the record again, and it lands on its own row.
    await send([{ ...hrv(1, 40) }]);
    expect(await live()).toEqual([
      [1, 40],
      [5, 40],
    ]);
  });
});
