/**
 * The one-shot repair of Health Connect workouts stored before the exercise
 * type carried its numbering (real Postgres).
 *
 * A synced session's Jetpack constant was read as a platform code, so a walk
 * (79) was stored as `other` and a basketball game (5) as cycling. The repair
 * tells the two numberings apart by whether the row was written while an
 * export import ran, rewrites a sport only while it still holds what the old
 * table wrote, and stamps the numbering on every row it reads, so a second
 * run finds nothing.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { makeUser } from "../kit/factories";
import { repairHealthConnectExerciseTypes } from "@/lib/jobs/health-connect-exercise-type-repair";

const SCHEME = "healthConnectExerciseTypeScheme";
const IMPORT_START = new Date("2026-11-01T10:00:00Z");
const IMPORT_END = new Date("2026-11-01T10:05:00Z");
const SYNCED_AT = new Date("2026-12-06T08:00:00Z");

let n = 0;
async function workout(
  userId: string,
  opts: {
    sportType: string;
    metadata: Record<string, unknown>;
    createdAt: Date;
    source?: "HEALTH_CONNECT" | "APPLE_HEALTH";
  },
) {
  n += 1;
  const startedAt = new Date(Date.UTC(2026, 9, 1, n));
  return getPrismaClient().workout.create({
    data: {
      userId,
      sportType: opts.sportType,
      startedAt,
      endedAt: new Date(startedAt.getTime() + 1_800_000),
      durationSec: 1800,
      source: opts.source ?? "HEALTH_CONNECT",
      externalId: `hc:00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
      metadata: opts.metadata as object,
      createdAt: opts.createdAt,
      updatedAt: opts.createdAt,
    },
  });
}

const read = (id: string) =>
  getPrismaClient().workout.findUniqueOrThrow({
    where: { id },
    select: { sportType: true, metadata: true, updatedAt: true },
  });

describe("Health Connect exercise type repair", () => {
  beforeEach(async () => {
    await truncateAllTables(getPrismaClient());
  });

  it("re-sports synced rows, keeps export rows and edited sports, and converges", async () => {
    const user = await makeUser();
    await getPrismaClient().importJob.create({
      data: {
        userId: user.id,
        kind: "health_connect",
        status: "done",
        uploadBytes: 1,
        startedAt: IMPORT_START,
        completedAt: IMPORT_END,
      },
    });

    // Synced, before the fix: Jetpack codes read as platform codes.
    const walk = await workout(user.id, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 79 },
      createdAt: SYNCED_AT,
    });
    const swim = await workout(user.id, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 74 },
      createdAt: SYNCED_AT,
    });
    const run = await workout(user.id, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 56 },
      createdAt: SYNCED_AT,
    });
    const hike = await workout(user.id, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 37 },
      createdAt: SYNCED_AT,
    });
    // Jetpack 5 is basketball; as a platform code it read as stationary bike.
    const basketball = await workout(user.id, {
      sportType: "cycling",
      metadata: { healthConnectExerciseType: 5 },
      createdAt: SYNCED_AT,
    });
    // A Jetpack number with no sport stays other.
    const sailing = await workout(user.id, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 58 },
      createdAt: SYNCED_AT,
    });
    // A sport something else set after the write stays.
    const edited = await workout(user.id, {
      sportType: "yoga",
      metadata: { healthConnectExerciseType: 56 },
      createdAt: SYNCED_AT,
    });
    // Written by the export import: platform 53 is walking, already right.
    const exported = await workout(user.id, {
      sportType: "walking",
      metadata: { healthConnectExerciseType: 53 },
      createdAt: new Date(IMPORT_START.getTime() + 60_000),
    });
    // Rows the pass must not read.
    const current = await workout(user.id, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 79, [SCHEME]: "platform" },
      createdAt: SYNCED_AT,
    });
    const apple = await workout(user.id, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 79 },
      createdAt: SYNCED_AT,
      source: "APPLE_HEALTH",
    });

    // Bounded: one batch of two leaves the rest for the next boot.
    const partial = await repairHealthConnectExerciseTypes(getPrismaClient(), {
      batchSize: 2,
      maxBatches: 1,
    });
    expect(partial).toMatchObject({ scanned: 2, done: false });

    const result = await repairHealthConnectExerciseTypes(getPrismaClient());
    expect(result.done).toBe(true);
    expect(partial.scanned + result.scanned).toBe(8);
    expect(partial.resported + result.resported).toBe(5);

    const sports = async (rows: Array<{ id: string }>) =>
      Promise.all(rows.map(async (r) => (await read(r.id)).sportType));
    expect(await sports([walk, swim, run, hike, basketball])).toEqual([
      "walking",
      "swimming",
      "running",
      "hiking",
      "basketball",
    ]);
    expect(await sports([sailing, edited, exported])).toEqual([
      "other",
      "yoga",
      "walking",
    ]);

    // The raw code stays; the numbering is added beside it.
    expect((await read(walk.id)).metadata).toEqual({
      healthConnectExerciseType: 79,
      [SCHEME]: "androidx",
    });
    expect((await read(exported.id)).metadata).toEqual({
      healthConnectExerciseType: 53,
      [SCHEME]: "platform",
    });
    expect((await read(edited.id)).metadata).toEqual({
      healthConnectExerciseType: 56,
      [SCHEME]: "androidx",
    });

    // Only a row whose sport changed moves its sync cursor.
    expect((await read(walk.id)).updatedAt.getTime()).toBeGreaterThan(
      SYNCED_AT.getTime(),
    );
    expect((await read(sailing.id)).updatedAt).toEqual(SYNCED_AT);
    expect((await read(exported.id)).updatedAt).toEqual(exported.createdAt);

    // Untouched.
    expect(await read(current.id)).toEqual({
      sportType: "other",
      metadata: { healthConnectExerciseType: 79, [SCHEME]: "platform" },
      updatedAt: SYNCED_AT,
    });
    expect((await read(apple.id)).metadata).toEqual({
      healthConnectExerciseType: 79,
    });

    expect(await repairHealthConnectExerciseTypes(getPrismaClient())).toEqual({
      scanned: 0,
      resported: 0,
      done: true,
    });
  });
});
