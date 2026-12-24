/**
 * The one-shot repair of Health Connect workouts stored before the exercise
 * type carried its numbering (real Postgres).
 *
 * The repair decides a row's numbering from its stored code alone: a code only
 * the Jetpack client defines came through the sync, one only the platform
 * defines came from an export, and a code both define is left as it is. No
 * import job is read, so an account restored from a backup is decided the
 * same way as the account it came from.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  emptyRestoreLinks,
  type RestoreContext,
} from "@/lib/export/restore-context";
import {
  buildWorkoutsBackupSlice,
  clearWorkouts,
  restoreWorkouts,
} from "@/lib/export/workouts-backup";
import { repairHealthConnectExerciseTypes } from "@/lib/jobs/health-connect-exercise-type-repair";

import { getPrismaClient, truncateAllTables } from "./setup";
import { makeUser } from "../kit/factories";

const SCHEME = "healthConnectExerciseTypeScheme";
const CREATED = new Date("2026-12-06T08:00:00Z");
const prisma = getPrismaClient();

let n = 0;
async function workout(
  userId: string,
  opts: {
    sportType: string;
    metadata: Record<string, unknown>;
    source?: "HEALTH_CONNECT" | "APPLE_HEALTH";
  },
) {
  n += 1;
  const startedAt = new Date(Date.UTC(2026, 9, 1, n));
  return prisma.workout.create({
    data: {
      userId,
      sportType: opts.sportType,
      startedAt,
      endedAt: new Date(startedAt.getTime() + 1_800_000),
      durationSec: 1800,
      source: opts.source ?? "HEALTH_CONNECT",
      externalId: `hc:00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
      metadata: opts.metadata as object,
      createdAt: CREATED,
      updatedAt: CREATED,
    },
  });
}

const read = (id: string) =>
  prisma.workout.findUniqueOrThrow({
    where: { id },
    select: { sportType: true, metadata: true, updatedAt: true },
  });

/** What the old shared table wrote for a code: it read every code as platform. */
async function legacyRows(userId: string) {
  return {
    // Jetpack-only codes: synced, stored as other.
    walk: await workout(userId, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 79 },
    }),
    swim: await workout(userId, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 74 },
    }),
    strength: await workout(userId, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 70 },
    }),
    // Jetpack-only without a sport: stamped, stays other.
    surfing: await workout(userId, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 72 },
    }),
    // Platform-only code (3, basketball): an export row, already right.
    exportedBasketball: await workout(userId, {
      sportType: "basketball",
      metadata: { healthConnectExerciseType: 3 },
    }),
    // Both numberings define these: undecided, left exactly as they are.
    run: await workout(userId, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 56 },
    }),
    hike: await workout(userId, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 37 },
    }),
    exportedWalk: await workout(userId, {
      sportType: "walking",
      metadata: { healthConnectExerciseType: 53 },
    }),
    // A sport set since the write stays; the numbering is still stamped.
    edited: await workout(userId, {
      sportType: "hiit",
      metadata: { healthConnectExerciseType: 79 },
    }),
    // Already stamped, or another source: never read.
    current: await workout(userId, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 79, [SCHEME]: "platform" },
    }),
    apple: await workout(userId, {
      sportType: "other",
      metadata: { healthConnectExerciseType: 79 },
      source: "APPLE_HEALTH",
    }),
  };
}

describe("Health Connect exercise type repair", () => {
  beforeEach(async () => {
    await truncateAllTables(prisma);
  });

  it("repairs decided rows, leaves undecided ones, and converges", async () => {
    const user = await makeUser();
    const rows = await legacyRows(user.id);

    // Bounded: one batch of two leaves the rest for the next run.
    const partial = await repairHealthConnectExerciseTypes(prisma, {
      batchSize: 2,
      maxBatches: 1,
    });
    expect(partial).toMatchObject({ stamped: 2, done: false });

    const result = await repairHealthConnectExerciseTypes(prisma);
    expect(result.done).toBe(true);
    // walk, swim, strength, surfing, exportedBasketball, edited.
    expect(partial.stamped + result.stamped).toBe(6);
    expect(partial.resported + result.resported).toBe(3);

    expect(await read(rows.walk.id)).toMatchObject({
      sportType: "walking",
      metadata: { healthConnectExerciseType: 79, [SCHEME]: "androidx" },
    });
    expect((await read(rows.walk.id)).updatedAt.getTime()).toBeGreaterThan(
      CREATED.getTime(),
    );
    expect((await read(rows.swim.id)).sportType).toBe("swimming");
    expect((await read(rows.strength.id)).sportType).toBe("strength");
    expect(await read(rows.surfing.id)).toEqual({
      sportType: "other",
      metadata: { healthConnectExerciseType: 72, [SCHEME]: "androidx" },
      updatedAt: CREATED,
    });
    expect(await read(rows.exportedBasketball.id)).toEqual({
      sportType: "basketball",
      metadata: { healthConnectExerciseType: 3, [SCHEME]: "platform" },
      updatedAt: CREATED,
    });
    expect(await read(rows.edited.id)).toEqual({
      sportType: "hiit",
      metadata: { healthConnectExerciseType: 79, [SCHEME]: "androidx" },
      updatedAt: CREATED,
    });

    for (const [row, sport, code] of [
      [rows.run, "other", 56],
      [rows.hike, "other", 37],
      [rows.exportedWalk, "walking", 53],
    ] as const) {
      expect(await read(row.id)).toEqual({
        sportType: sport,
        metadata: { healthConnectExerciseType: code },
        updatedAt: CREATED,
      });
    }
    expect(await read(rows.current.id)).toEqual({
      sportType: "other",
      metadata: { healthConnectExerciseType: 79, [SCHEME]: "platform" },
      updatedAt: CREATED,
    });
    expect((await read(rows.apple.id)).metadata).toEqual({
      healthConnectExerciseType: 79,
    });

    expect(await repairHealthConnectExerciseTypes(prisma)).toEqual({
      stamped: 0,
      resported: 0,
      done: true,
    });
  });

  it("decides a restored account the same way, with no import job", async () => {
    const user = await makeUser();
    // An export run on the source account: its job does not travel.
    await prisma.importJob.create({
      data: {
        userId: user.id,
        kind: "health_connect",
        status: "done",
        uploadBytes: 1,
        startedAt: new Date(CREATED.getTime() - 60_000),
        completedAt: new Date(CREATED.getTime() + 60_000),
      },
    });
    await legacyRows(user.id);
    const slice = await buildWorkoutsBackupSlice(prisma, user.id, true);

    // Restored onto an instance that never ran the export: no import job.
    await prisma.importJob.deleteMany({});
    await prisma.$transaction(async (tx) => {
      const ctx = {
        tx,
        ownerId: user.id,
        cleared: {},
        links: emptyRestoreLinks(),
        payload: {
          workouts: slice.workouts,
          workoutTombstones: slice.workoutTombstones,
        },
      } as unknown as RestoreContext;
      await clearWorkouts(ctx);
      await restoreWorkouts(ctx);
    });
    expect(await prisma.importJob.count()).toBe(0);

    await repairHealthConnectExerciseTypes(prisma);

    const restored = await prisma.workout.findMany({
      where: { userId: user.id, source: "HEALTH_CONNECT" },
      select: { sportType: true, metadata: true },
    });
    const seen = restored
      .map((w) => {
        const meta = w.metadata as Record<string, unknown>;
        return `${meta.healthConnectExerciseType}:${meta[SCHEME] ?? "-"}:${w.sportType}`;
      })
      .sort();
    expect(seen).toEqual(
      [
        "79:androidx:walking",
        "79:androidx:hiit",
        "74:androidx:swimming",
        "70:androidx:strength",
        "72:androidx:other",
        "3:platform:basketball",
        "56:-:other",
        "37:-:other",
        "53:-:walking",
        "79:platform:other",
      ].sort(),
    );
  });
});
