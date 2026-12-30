/**
 * One session is one workout whichever tables filed it (real Postgres).
 *
 * The duplicate match compares sports, so a sport that moves to another
 * bucket has to move for every copy of a session: the rows an older table
 * wrote, the copy that kept no label, and the iPhone's row, whose build folds
 * climbing, squash and a dozen more into `other` without saying which.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { beforeEach, describe, expect, it } from "vitest";

import type { MeasurementSource, Prisma } from "@/generated/prisma/client";
import { handleWorkoutSportRepair } from "@/lib/jobs/workout-sport-repair";
import { streamParseExportXml } from "@/lib/measurements/import-apple-health-export";
import { pickCanonicalWorkoutRows } from "@/lib/measurements/pick-canonical-workout-rows";
import { upsertPolarWorkouts } from "@/lib/polar/sync-workouts";
import { createBatchWorkoutSchema } from "@/lib/validations/workout";
import { ingestWorkoutBatch } from "@/lib/workouts/batch-ingest/ingest";
import { rememberDeletedWorkout } from "@/lib/workouts/tombstones";
import {
  hasUnsettledSports,
  moveStoredSports,
  settleAppSports,
} from "@/lib/workouts/stored-sport";

import { getPrismaClient, truncateAllTables } from "./setup";
import { makeUser } from "../kit/factories";

const prisma = getPrismaClient();
const START = new Date("2026-10-03T09:00:00.000Z");
const END = new Date("2026-10-03T10:00:00.000Z");
const BEFORE = new Date("2026-10-03T12:00:00.000Z");
const UUID = "6C1E6A0F-0D4B-4C2F-9F0A-6E3B2D1C0A9F";
const HK = "HKWorkoutActivityType";

let user: { id: string };
let n = 0;

beforeEach(async () => {
  await truncateAllTables(prisma);
  user = await makeUser();
});

/** A stored workout; each call takes its own hour unless `at` says otherwise. */
async function stored(
  source: MeasurementSource,
  sportType: string,
  metadata: Record<string, unknown> | null,
  opts: { at?: Date; userId?: string; externalId?: string } = {},
) {
  n += 1;
  const startedAt = opts.at ?? new Date(START.getTime() + n * 86_400_000);
  return prisma.workout.create({
    data: {
      userId: opts.userId ?? user.id,
      source,
      sportType,
      startedAt,
      endedAt: new Date(startedAt.getTime() + 3_600_000),
      durationSec: 3600,
      externalId: opts.externalId ?? `row-${n}`,
      ...(metadata ? { metadata: metadata as Prisma.InputJsonObject } : {}),
      createdAt: BEFORE,
      updatedAt: BEFORE,
    },
  });
}

const read = (id: string) =>
  prisma.workout.findUniqueOrThrow({
    where: { id },
    select: { sportType: true, metadata: true, updatedAt: true },
  });
const sportOf = async (id: string) => (await read(id)).sportType;

const all = () =>
  prisma.workout.findMany({
    where: { userId: user.id },
    orderBy: [{ startedAt: "asc" }, { id: "asc" }],
  });

/** How many workouts the lists show. */
const shown = async () => pickCanonicalWorkoutRows(await all()).length;

/** The session as an iPhone build syncs it. */
function sync(
  entry: { sportType: string; healthKitActivityType?: number },
  externalId = UUID,
) {
  const { workouts } = createBatchWorkoutSchema.parse({
    workouts: [
      {
        ...entry,
        startedAt: START.toISOString(),
        endedAt: END.toISOString(),
        source: "APPLE_HEALTH",
        externalId,
      },
    ],
  });
  return ingestWorkoutBatch({
    userId: user.id,
    scoped: false,
    keepRoutes: false,
    sourcePriorityJson: null,
    workouts,
    ipAddress: null,
  });
}

/** The same session as an Apple Health export states it. */
function importExport(type: string) {
  const path = join(
    mkdtempSync(join(tmpdir(), "healthlog-sport-settle-")),
    "export.xml",
  );
  writeFileSync(
    path,
    `<?xml version="1.0" encoding="UTF-8"?>
<HealthData locale="en_US">
<Workout workoutActivityType="${HK}${type}" duration="60" durationUnit="min" sourceName="Watch" sourceVersion="11" startDate="2026-10-03 09:00:00 +0000" endDate="2026-10-03 10:00:00 +0000"/>
</HealthData>`,
  );
  return streamParseExportXml({
    xmlPath: path,
    userId: user.id,
    userTimezone: "UTC",
    prisma,
  });
}

describe("rows an older table wrote", () => {
  it("move by their own label, and only while they hold what was written", async () => {
    const moves = [
      [
        "APPLE_HEALTH",
        "tennis",
        { activityType: `${HK}Badminton` },
        "badminton",
      ],
      ["APPLE_HEALTH", "strength", { activityType: `${HK}Boxing` }, "other"],
      ["GARMIN", "other", { garminActivity: "snow_shoe_ws" }, "hiking"],
      ["IMPORT", "other", { fitSport: "snowshoeing" }, "hiking"],
      ["POLAR", "tennis", { polarDetailedSportInfo: "BADMINTON" }, "badminton"],
      ["STRAVA", "tennis", { stravaType: "Badminton" }, "badminton"],
      ["WHOOP", "hiit", { whoopSportId: 39 }, "other"],
      ["WHOOP", "hiit", { whoopSportName: "martial-arts" }, "other"],
      [
        "HEALTH_CONNECT",
        "other",
        {
          healthConnectExerciseType: 66,
          healthConnectExerciseTypeScheme: "androidx",
        },
        "tennis",
      ],
      [
        "HEALTH_CONNECT",
        "other",
        {
          healthConnectExerciseType: 25,
          healthConnectExerciseTypeScheme: "platform",
        },
        "rowing",
      ],
    ] as const;
    const rows = [];
    for (const [source, from, metadata, to] of moves) {
      rows.push({
        id: (await stored(source, from, metadata)).id,
        metadata,
        to,
      });
    }
    const stays = [
      // Someone or something set the sport since.
      await stored("STRAVA", "golf", { stravaType: "Badminton" }),
      // The sender's own word.
      await stored("MANUAL", "tennis", null),
      await stored("EXTERNAL", "tennis", null),
      // Tennis that is tennis, and an elliptical in the other numbering.
      await stored("POLAR", "tennis", { polarDetailedSportInfo: "TENNIS" }),
      await stored("HEALTH_CONNECT", "other", {
        healthConnectExerciseType: 25,
      }),
    ];
    // An account on its way out is frozen.
    const leaving = await makeUser();
    await prisma.user.update({
      where: { id: leaving.id },
      data: { deletionRequestedAt: new Date() },
    });
    stays.push(
      await stored(
        "STRAVA",
        "tennis",
        { stravaType: "Badminton" },
        { userId: leaving.id },
      ),
    );

    expect(await hasUnsettledSports(prisma)).toBe(true);
    // Bounded: one batch of three leaves the rest for the next run.
    expect(
      await moveStoredSports(prisma, { batchSize: 3, maxBatches: 1 }),
    ).toEqual({ updated: 3, done: false });
    expect(await handleWorkoutSportRepair([], prisma)).toMatchObject({
      ok: true,
      did: { updated: 7 },
    });

    for (const { id, metadata, to } of rows) {
      const row = await read(id);
      expect(row, JSON.stringify(metadata)).toMatchObject({
        sportType: to,
        metadata,
      });
      expect(row.updatedAt.getTime()).toBeGreaterThan(BEFORE.getTime());
    }
    for (const row of stays) {
      expect(await read(row.id)).toEqual({
        sportType: row.sportType,
        metadata: row.metadata,
        updatedAt: BEFORE,
      });
    }
    // Converged: nothing left, and a second run writes nothing.
    expect(await hasUnsettledSports(prisma)).toBe(false);
    expect(await moveStoredSports(prisma)).toEqual({ updated: 0, done: true });
    expect(await settleAppSports(prisma)).toEqual({ updated: 0, done: true });
  });

  it("take the twin that kept no label along", async () => {
    const at = new Date("2026-05-01T18:00:00Z");
    await stored(
      "APPLE_HEALTH",
      "strength",
      { activityType: `${HK}Boxing` },
      { at, externalId: "workout:a" },
    );
    // Stored before the provider's label was kept.
    const twin = await stored("WHOOP", "strength", null, {
      at: new Date(at.getTime() + 60_000),
    });
    const later = await stored("WHOOP", "strength", null, {
      at: new Date(at.getTime() + 6 * 60_000),
    });
    expect(await shown()).toBe(2);

    await moveStoredSports(prisma);

    expect(await sportOf(twin.id)).toBe("other");
    expect(await sportOf(later.id)).toBe("strength");
    expect(await shown()).toBe(2);
  });

  it("move climbing and surfing wherever the source named them", async () => {
    const moves = [
      [
        "APPLE_HEALTH",
        "other",
        { activityType: `${HK}SurfingSports` },
        "surfing",
      ],
      ["APPLE_HEALTH", "other", { activityType: `${HK}Climbing` }, "climbing"],
      [
        "APPLE_HEALTH",
        "crossTraining",
        { activityType: `${HK}Climbing` },
        "climbing",
      ],
      [
        "HEALTH_CONNECT",
        "other",
        {
          healthConnectExerciseType: 72,
          healthConnectExerciseTypeScheme: "androidx",
        },
        "surfing",
      ],
      [
        "HEALTH_CONNECT",
        "other",
        {
          healthConnectExerciseType: 29,
          healthConnectExerciseTypeScheme: "platform",
        },
        "climbing",
      ],
      ["GARMIN", "other", { garminActivity: "surfing_v2" }, "surfing"],
      [
        "GARMIN",
        "crossTraining",
        { garminActivity: "indoor_climbing" },
        "climbing",
      ],
      [
        "GOOGLE_HEALTH",
        "other",
        { googleExerciseType: "BOULDERING" },
        "climbing",
      ],
      ["IMPORT", "crossTraining", { fitSport: "rock_climbing" }, "climbing"],
      ["OURA", "other", { ouraActivity: "surfing" }, "surfing"],
      ["POLAR", "other", { polarDetailedSportInfo: "SURFING" }, "surfing"],
      ["STRAVA", "crossTraining", { stravaType: "RockClimbing" }, "climbing"],
      ["STRAVA", "other", { stravaType: "Kitesurf" }, "surfing"],
      ["WHOOP", "other", { whoopSportId: 64 }, "surfing"],
      [
        "WHOOP",
        "crossTraining",
        { whoopSportName: "rock_climbing" },
        "climbing",
      ],
    ] as const;
    const rows = [];
    for (const [source, from, metadata, to] of moves) {
      rows.push({
        id: (await stored(source, from, metadata)).id,
        metadata,
        to,
      });
    }
    const stays = [
      // Set by someone or something since.
      await stored("STRAVA", "golf", { stravaType: "Surfing" }),
      // Nothing says what these were.
      await stored("MANUAL", "other", null),
      await stored("APPLE_HEALTH", "other", null),
      await stored("STRAVA", "crossTraining", { stravaType: "Crossfit" }),
    ];

    expect(await moveStoredSports(prisma)).toEqual({
      updated: rows.length,
      done: true,
    });

    for (const { id, metadata, to } of rows) {
      expect(await read(id), JSON.stringify(metadata)).toMatchObject({
        sportType: to,
        metadata,
      });
    }
    for (const row of stays) {
      expect(await sportOf(row.id)).toBe(row.sportType);
    }
    expect(await hasUnsettledSports(prisma)).toBe(false);
  });

  it("take an iPhone row along whose sport was a guess from them", async () => {
    await stored(
      "STRAVA",
      "crossTraining",
      { stravaType: "RockClimbing" },
      { at: START },
    );
    const app = await stored(
      "APPLE_HEALTH",
      "crossTraining",
      { guessedSport: "crossTraining", device: "Watch" },
      { at: START, externalId: UUID },
    );
    expect(await shown()).toBe(1);

    await moveStoredSports(prisma);

    expect(await read(app.id)).toMatchObject({
      sportType: "climbing",
      metadata: { guessedSport: "climbing", device: "Watch" },
    });
    expect(await shown()).toBe(1);
  });

  it("are still one workout after one source syncs it again", async () => {
    const strava = await stored(
      "STRAVA",
      "tennis",
      { stravaType: "Badminton" },
      { at: START },
    );
    await stored(
      "POLAR",
      "tennis",
      { polarDetailedSportInfo: "BADMINTON" },
      { at: START, externalId: "polar-1" },
    );
    expect(await shown()).toBe(1);

    await upsertPolarWorkouts(user.id, [
      {
        externalId: "polar-1",
        sportType: "badminton",
        startedAt: START,
        endedAt: END,
        durationSec: 3600,
        totalEnergyKcal: null,
        totalDistanceM: null,
        avgHeartRate: 131,
        maxHeartRate: null,
        elevationM: null,
        metadata: { polarDetailedSportInfo: "BADMINTON" },
      },
    ]);

    expect(await sportOf(strava.id)).toBe("badminton");
    expect(await shown()).toBe(1);
  });
});

describe("an iPhone build that sends no HealthKit type", () => {
  // Climbing and surfing are `other` in the app; squash is `other` there and
  // tennis here; a triathlon is swimming and cross training.
  it.each([
    ["Climbing", "other", "climbing"],
    ["SurfingSports", "other", "surfing"],
    ["Squash", "other", "tennis"],
    ["SwimBikeRun", "swimming", "crossTraining"],
    // An app before 1.2.0.
    ["Badminton", "other", "badminton"],
  ])("shares one row with the export: %s", async (type, sent, expected) => {
    const expectOne = async () => {
      const rows = await all();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        externalId: UUID,
        sportType: expected,
        metadata: { activityType: `${HK}${type}` },
      });
    };
    await sync({ sportType: sent });
    await importExport(type);
    await expectOne();
    // Neither side moves it back.
    await sync({ sportType: sent });
    await importExport(type);
    await expectOne();

    await prisma.workout.deleteMany({});
    await importExport(type);
    await sync({ sportType: sent });
    await expectOne();
  });

  it("takes the sport of another source's copy, in either order", async () => {
    await sync({ sportType: "other" });
    const app = (await all())[0]!;
    await stored(
      "GARMIN",
      "climbing",
      { garminActivity: "rock_climbing" },
      { at: new Date(START.getTime() + 90_000) },
    );
    await settleAppSports(prisma, { userId: user.id });
    expect(await sportOf(app.id)).toBe("climbing");
    expect(await shown()).toBe(1);

    await prisma.workout.deleteMany({ where: { source: "APPLE_HEALTH" } });
    await sync({ sportType: "other" });
    expect(await shown()).toBe(1);
  });

  it("keeps its sport where the other copy says something else", async () => {
    // A walk another device detected during a hockey game, a short dance
    // inside the hour, and a boxing copy that already agrees on `other`.
    await sync({ sportType: "other" });
    const app = (await all())[0]!;
    const walk = await stored(
      "OURA",
      "walking",
      { ouraActivity: "walking" },
      {
        at: START,
      },
    );
    await settleAppSports(prisma, { userId: user.id });
    expect(await sportOf(app.id)).toBe("other");

    await prisma.workout.delete({ where: { id: walk.id } });
    await stored("WHOOP", "other", { whoopSportId: 39 }, { at: START });
    await stored("OURA", "dance", { ouraActivity: "dance" }, { at: START });
    await settleAppSports(prisma, { userId: user.id });
    expect(await sportOf(app.id)).toBe("other");
  });

  it.each([
    ["swimming", "crossTraining", { garminActivity: "multi_sport" }],
    ["mixedCardio", "hiit", { garminActivity: "hiit" }],
  ])(
    "keeps a sport the app names: %s beside a %s copy",
    async (sent, copied, metadata) => {
      await sync({ sportType: sent });
      await stored("GARMIN", copied, metadata, { at: START });
      expect(await settleAppSports(prisma, { userId: user.id })).toEqual({
        updated: 0,
        done: true,
      });
      expect(
        (await all()).find((row) => row.source === "APPLE_HEALTH"),
      ).toMatchObject({ sportType: sent, metadata: null });
    },
  );

  /** The app's `other`, given climbing by a Strava climb. */
  async function guessed() {
    await stored(
      "STRAVA",
      "climbing",
      { stravaType: "RockClimbing" },
      { at: START },
    );
    await sync({ sportType: "other" });
    const row = await appRow();
    expect(row).toMatchObject({
      sportType: "climbing",
      metadata: { guessedSport: "climbing" },
    });
    return row;
  }
  async function appRow() {
    const rows = (await all()).filter((row) => row.source === "APPLE_HEALTH");
    expect(rows).toHaveLength(1);
    return rows[0]!;
  }

  it.each([
    ["Climbing", "climbing"],
    ["Squash", "tennis"],
    ["Volleyball", "other"],
    ["Other", "other"],
  ])("lets the export replace the guess: %s", async (type, expected) => {
    const row = await guessed();
    await importExport(type);
    for (let again = 0; again < 2; again++) {
      expect(await appRow()).toMatchObject({
        id: row.id,
        externalId: UUID,
        sportType: expected,
      });
      expect((await appRow()).metadata).toEqual({
        activityType: `${HK}${type}`,
      });
      // Neither another sync nor another import guesses again.
      await sync({ sportType: "other" });
      await importExport(type);
    }
    expect(await hasUnsettledSports(prisma)).toBe(false);
  });

  it("folds an export whose type this server does not know", async () => {
    await guessed();
    await importExport("SomethingNew");
    expect((await appRow()).sportType).toBe("climbing");
  });

  it.each([
    // 43 is squash, 51 is volleyball.
    [43, "Squash", "tennis"],
    [51, "Volleyball", "other"],
  ])(
    "lets a later build's type replace the guess: %i",
    async (healthKitActivityType, type, expected) => {
      const row = await guessed();
      await sync({ sportType: "other", healthKitActivityType });
      const typed = await appRow();
      expect(typed).toMatchObject({ id: row.id, sportType: expected });
      expect(typed.metadata).toEqual({ activityType: `${HK}${type}` });
      expect(typed.updatedAt.getTime()).toBeGreaterThan(
        row.updatedAt.getTime(),
      );
    },
  );

  it("takes the type of an export row stored beside the guess", async () => {
    const row = await guessed();
    await stored(
      "APPLE_HEALTH",
      "other",
      { activityType: `${HK}Volleyball` },
      { at: START, externalId: "workout:beside" },
    );
    await settleAppSports(prisma);
    expect(await sportOf(row.id)).toBe("other");
    expect(await hasUnsettledSports(prisma)).toBe(false);
  });

  it("does not guess against an export row that agrees with the app", async () => {
    await stored("STRAVA", "climbing", null, { at: START });
    await stored(
      "APPLE_HEALTH",
      "other",
      { activityType: `${HK}Volleyball` },
      { at: START, externalId: "workout:beside" },
    );
    const app = await stored("APPLE_HEALTH", "other", null, { at: START });
    expect(await hasUnsettledSports(prisma)).toBe(false);
    await settleAppSports(prisma);
    expect(await sportOf(app.id)).toBe("other");
  });

  it("keeps a sport set on the row since the guess", async () => {
    const row = await guessed();
    await prisma.workout.update({
      where: { id: row.id },
      data: { sportType: "yoga" },
    });
    await sync({ sportType: "other", healthKitActivityType: 43 });
    expect((await appRow()).sportType).toBe("yoga");
  });

  it("stays deleted when a guessed workout returns under another id", async () => {
    const row = await guessed();
    await prisma.$transaction(async (tx) => {
      await rememberDeletedWorkout(tx, user.id, row);
      await tx.workout.delete({ where: { id: row.id } });
    });
    const result = await sync(
      { sportType: "other", healthKitActivityType: 43 },
      "0A6E3B2D-0D4B-4C2F-9F0A-6E3B2D1C0A9F",
    );
    expect(result.entries[0]).toMatchObject({ status: "skipped" });
  });

  it("stays out when the export's copy was deleted in HealthLog", async () => {
    await importExport("Climbing");
    const row = (await all())[0]!;
    await prisma.$transaction(async (tx) => {
      await rememberDeletedWorkout(tx, user.id, row);
      await tx.workout.delete({ where: { id: row.id } });
    });
    const result = await sync({ sportType: "other" });
    expect(result.entries[0]).toMatchObject({
      status: "skipped",
      reason: "deleted_in_healthlog",
    });
    expect(await all()).toHaveLength(0);
  });
});

describe("an iPhone build that sends the HealthKit type", () => {
  it("is filed by the server, as the export is", async () => {
    // 9 is climbing.
    await sync({ sportType: "other", healthKitActivityType: 9 });
    expect((await all())[0]).toMatchObject({
      sportType: "climbing",
      metadata: { activityType: `${HK}Climbing` },
    });
    await importExport("Climbing");
    expect(await all()).toHaveLength(1);
  });

  it("keeps the sent sport for a type this server does not know", async () => {
    await sync({ sportType: "running", healthKitActivityType: 9999 });
    expect((await all())[0]).toMatchObject({
      sportType: "running",
      metadata: null,
    });
  });

  it("tells a workout an earlier build stored which activity it was", async () => {
    await sync({ sportType: "other" });
    await sync({ sportType: "other", healthKitActivityType: 43 });
    const rows = await all();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      sportType: "tennis",
      metadata: { activityType: `${HK}Squash` },
    });
  });
});
