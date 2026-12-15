/**
 * A Health Connect workout stored before its exercise type carried a
 * numbering, met again by the sync (real Postgres).
 *
 * The boot repair leaves the codes both numberings define alone (running 56,
 * hiking 37, basketball 5). A session the phone sends again decides them: the
 * same code arriving in the Jetpack numbering means the row was stored from
 * the sync, because an export stores a different number for the same sport.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { HealthConnectSink } from "@/lib/import/health-connect/sink";

import { getPrismaClient, truncateAllTables } from "./setup";
import { makeUser } from "../kit/factories";

const SCHEME = "healthConnectExerciseTypeScheme";
const CREATED = new Date("2026-11-20T08:00:00Z");
const prisma = getPrismaClient();

let n = 0;
async function stored(
  userId: string,
  sportType: string,
  metadata: Record<string, unknown>,
) {
  n += 1;
  const startedAt = new Date(Date.UTC(2026, 9, 1, n));
  return prisma.workout.create({
    data: {
      userId,
      sportType,
      startedAt,
      endedAt: new Date(startedAt.getTime() + 1_800_000),
      durationSec: 1800,
      source: "HEALTH_CONNECT",
      externalId: `hc:00000000-0000-0000-0000-${String(n).padStart(12, "0")}`,
      metadata: metadata as object,
      createdAt: CREATED,
      updatedAt: CREATED,
    },
  });
}

/** The session the phone sends again for a stored row. */
function again(
  row: { externalId: string | null; startedAt: Date; endedAt: Date },
  exerciseType: number,
) {
  return {
    uuid: row.externalId!.slice(3),
    externalId: row.externalId!,
    exerciseType,
    start: row.startedAt.getTime(),
    end: row.endedAt.getTime(),
    origin: null,
  };
}

const read = (id: string) =>
  prisma.workout.findUniqueOrThrow({
    where: { id },
    select: { sportType: true, metadata: true, updatedAt: true },
  });

describe("Health Connect exercise type on a session sent again", () => {
  beforeEach(async () => {
    await truncateAllTables(prisma);
  });

  it("re-sports a synced row the old table got wrong and stamps its numbering", async () => {
    const user = await makeUser();
    // Synced before the Jetpack table: the old table read 56 and 37 as
    // platform codes (other) and 5 as platform stationary biking.
    const run = await stored(user.id, "other", {
      healthConnectExerciseType: 56,
    });
    const hike = await stored(user.id, "other", {
      healthConnectExerciseType: 37,
    });
    const ball = await stored(user.id, "cycling", {
      healthConnectExerciseType: 5,
    });

    const sink = new HealthConnectSink(prisma, user.id, "sync");
    const outcomes = await sink.writeWorkouts(
      [again(run, 56), again(hike, 37), again(ball, 5)],
      "androidx",
    );
    expect(outcomes).toEqual([
      { status: "updated" },
      { status: "updated" },
      { status: "updated" },
    ]);

    const [r, h, b] = await Promise.all([
      read(run.id),
      read(hike.id),
      read(ball.id),
    ]);
    expect(r.sportType).toBe("running");
    expect(h.sportType).toBe("hiking");
    expect(b.sportType).toBe("basketball");
    for (const row of [r, h, b]) {
      expect(row.metadata).toMatchObject({ [SCHEME]: "androidx" });
      expect(row.updatedAt.getTime()).toBeGreaterThan(CREATED.getTime());
    }

    // Stamped rows are decided: a third send changes nothing.
    expect(await sink.writeWorkouts([again(run, 56)], "androidx")).toEqual([
      { status: "unchanged" },
    ]);
  });

  it("leaves an export row, an edited sport and a stamped row as they are", async () => {
    const user = await makeUser();
    // An export stored running as platform 33; the phone sends Jetpack 56.
    const exported = await stored(user.id, "running", {
      healthConnectExerciseType: 33,
    });
    // Synced as 56, its sport set since: stamped, sport kept.
    const edited = await stored(user.id, "trail_running", {
      healthConnectExerciseType: 56,
    });
    // Already carries its numbering: never read.
    const current = await stored(user.id, "other", {
      healthConnectExerciseType: 56,
      [SCHEME]: "platform",
    });

    const sink = new HealthConnectSink(prisma, user.id, "sync");
    const outcomes = await sink.writeWorkouts(
      [again(exported, 56), again(edited, 56), again(current, 56)],
      "androidx",
    );
    expect(outcomes).toEqual([
      { status: "unchanged" },
      { status: "unchanged" },
      { status: "unchanged" },
    ]);

    const e = await read(exported.id);
    expect(e).toMatchObject({ sportType: "running", updatedAt: CREATED });
    expect(e.metadata).not.toHaveProperty(SCHEME);

    const d = await read(edited.id);
    expect(d).toMatchObject({ sportType: "trail_running", updatedAt: CREATED });
    expect(d.metadata).toMatchObject({ [SCHEME]: "androidx" });

    expect(await read(current.id)).toMatchObject({
      sportType: "other",
      metadata: { [SCHEME]: "platform" },
      updatedAt: CREATED,
    });
  });

  it("touches no other account's row with the same id", async () => {
    const owner = await makeUser();
    const other = await makeUser();
    const row = await stored(owner.id, "other", {
      healthConnectExerciseType: 56,
    });
    await new HealthConnectSink(prisma, other.id, "sync").writeWorkouts(
      [again(row, 56)],
      "androidx",
    );
    expect(await read(row.id)).toMatchObject({
      sportType: "other",
      updatedAt: CREATED,
    });
  });
});

describe("an export code outside the range a sport code can take", () => {
  beforeEach(async () => {
    await truncateAllTables(prisma);
  });

  it("decides nothing for that session and still settles the others", async () => {
    const user = await makeUser();
    const huge = await stored(user.id, "other", {
      healthConnectExerciseType: 3_000_000_000,
    });
    const run = await stored(user.id, "other", {
      healthConnectExerciseType: 56,
    });

    const outcomes = await new HealthConnectSink(
      prisma,
      user.id,
      "sync",
    ).writeWorkouts([again(huge, 3_000_000_000), again(run, 56)], "androidx");
    expect(outcomes).toEqual([{ status: "unchanged" }, { status: "updated" }]);
    expect(await read(huge.id)).toMatchObject({
      sportType: "other",
      updatedAt: CREATED,
    });
    expect((await read(run.id)).sportType).toBe("running");
  });
});
