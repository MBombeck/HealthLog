/**
 * A workout the person deletes stays deleted, whichever path would write it
 * again (#1815), against a real Postgres:
 *
 *   - a provider sync (Garmin here; every write path goes through the same
 *     helper, `workout-tombstone-guard.test.ts` holds them to it) drops the
 *     deleted workout and writes the rest;
 *   - the Health Connect write answers the deleted session `skipped` with
 *     `deleted_in_healthlog`;
 *   - a deletion at the source writes no tombstone, so the session comes
 *     back with the next sync;
 *   - a file the person imports on purpose (a Health Connect export, a FIT
 *     file) lifts the deletion of what it holds, and the next sync of any
 *     other deleted workout is still held back;
 *   - a measurement follows the same rule (`personDeletionHolds`).
 */
import { beforeEach, describe, expect, it } from "vitest";

import { deleteWorkout } from "@/lib/workouts/delete-workout";
import { deleteSourceWorkouts } from "@/lib/workouts/delete-by-external-ids";
import { upsertGarminWorkouts } from "@/lib/garmin/sync-workouts";
import { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { ingestWorkoutBatch } from "@/lib/workouts/batch-ingest/ingest";
import { personDeletion } from "@/lib/sync/tombstone-repost";

import { makeUser, makeWorkout } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const START = new Date("2026-11-02T06:00:00.000Z");
const END = new Date("2026-11-02T06:45:00.000Z");

beforeEach(() => truncateAllTables(prisma));

function garminRow(externalId: string, startedAt = START) {
  return {
    externalId,
    sportType: "running" as const,
    startedAt,
    endedAt: new Date(startedAt.getTime() + 45 * 60_000),
    durationSec: 2700,
    totalEnergyKcal: 410,
    totalDistanceM: 7200,
    avgHeartRate: 148,
    maxHeartRate: 171,
    stepCount: 7000,
    elevationM: 40,
    metadata: {},
  };
}

describe("workout tombstones", () => {
  it("keeps a deleted Garmin workout out of the next sync and writes the rest", async () => {
    const user = await makeUser();
    const stored = await makeWorkout(user, {
      sportType: "running",
      startedAt: START,
      endedAt: END,
      durationSec: 2700,
      source: "GARMIN",
      externalId: "garmin-1",
    });

    expect(
      await deleteWorkout({ userId: user.id, id: stored.id, ipAddress: null }),
    ).toEqual({ kind: "deleted" });

    const later = new Date(START.getTime() + 86_400_000);
    await upsertGarminWorkouts(
      user.id,
      [garminRow("garmin-1"), garminRow("garmin-2", later)],
      { emitArrivals: false },
    );

    const rows = await prisma.workout.findMany({
      where: { userId: user.id },
      select: { externalId: true },
    });
    expect(rows.map((r) => r.externalId)).toEqual(["garmin-2"]);
  });

  it("answers a deleted Health Connect session skipped, and a source deletion leaves no tombstone", async () => {
    const user = await makeUser();
    const sink = new HealthConnectSink(prisma, user.id, "sync");
    const session = (externalId: string) => ({
      uuid: externalId.slice(3),
      externalId,
      exerciseType: 56,
      start: START.getTime(),
      end: END.getTime(),
      origin: null,
    });

    expect(
      await sink.writeWorkouts([session("hc:a"), session("hc:b")], "androidx"),
    ).toEqual([{ status: "inserted" }, { status: "inserted" }]);

    // The person deletes one in HealthLog; Health Connect deletes the other.
    const a = await prisma.workout.findFirstOrThrow({
      where: { userId: user.id, externalId: "hc:a" },
    });
    await deleteWorkout({ userId: user.id, id: a.id, ipAddress: null });
    await deleteSourceWorkouts(user.id, ["hc:b"], "HEALTH_CONNECT");

    expect(
      await prisma.workoutTombstone.findMany({
        where: { userId: user.id },
        select: { source: true, externalId: true, sessionKey: true },
      }),
    ).toEqual([
      { source: "HEALTH_CONNECT", externalId: "hc:a", sessionKey: null },
    ]);

    expect(
      await sink.writeWorkouts([session("hc:a"), session("hc:b")], "androidx"),
    ).toEqual([
      { status: "skipped", reason: "deleted_in_healthlog" },
      { status: "inserted" },
    ]);
  });
  it("lifts the deletion for the workouts of a file the person imports", async () => {
    const user = await makeUser();
    const session = (externalId: string) => ({
      uuid: externalId.slice(3),
      externalId,
      exerciseType: 56,
      start: START.getTime(),
      end: END.getTime(),
      origin: null,
    });
    const sync = new HealthConnectSink(prisma, user.id, "sync");
    await sync.writeWorkouts([session("hc:a")], "androidx");
    const a = await prisma.workout.findFirstOrThrow({
      where: { userId: user.id, externalId: "hc:a" },
    });
    await deleteWorkout({ userId: user.id, id: a.id, ipAddress: null });

    // The phone's sync keeps it out; the person's own export brings it back.
    expect(await sync.writeWorkouts([session("hc:a")], "androidx")).toEqual([
      { status: "skipped", reason: "deleted_in_healthlog" },
    ]);
    const file = new HealthConnectSink(prisma, user.id, "file-import");
    expect(await file.writeWorkouts([session("hc:a")], "platform")).toEqual([
      { status: "inserted" },
    ]);
    expect(
      await prisma.workoutTombstone.count({ where: { userId: user.id } }),
    ).toBe(0);

    // A FIT file does the same for the workout it holds.
    const fit = await makeWorkout(user, {
      sportType: "running",
      startedAt: new Date(START.getTime() + 2 * 86_400_000),
      endedAt: new Date(END.getTime() + 2 * 86_400_000),
      durationSec: 2700,
      source: "IMPORT",
      externalId: "fit:session-1",
    });
    await deleteWorkout({ userId: user.id, id: fit.id, ipAddress: null });
    const entry = {
      sportType: "running",
      startedAt: fit.startedAt,
      endedAt: fit.endedAt!,
      externalId: "fit:session-1",
    };
    const batch = (origin?: "file-import") =>
      ingestWorkoutBatch({
        userId: user.id,
        scoped: false,
        keepRoutes: false,
        sourcePriorityJson: null,
        workouts: [entry] as never,
        refusedSampleIndices: new Set(),
        ipAddress: null,
        sourceOverride: "IMPORT",
        ...(origin ? { origin } : {}),
      });
    expect((await batch()).entries[0]).toMatchObject({
      status: "skipped",
      reason: "deleted_in_healthlog",
    });
    expect((await batch("file-import")).entries[0]).toMatchObject({
      status: "inserted",
    });
  });
  it("holds a measurement the person deleted by the same rule", async () => {
    const user = await makeUser();
    const day = [{ dayKey: "2026-11-02", value: 8000 }];
    const sync = new HealthConnectSink(prisma, user.id, "sync");
    await sync.writeDayTotals("ACTIVITY_STEPS", day, "UTC");
    await prisma.measurement.updateMany({
      where: { userId: user.id, type: "ACTIVITY_STEPS" },
      data: personDeletion(),
    });
    const live = () =>
      prisma.measurement.count({
        where: { userId: user.id, type: "ACTIVITY_STEPS", deletedAt: null },
      });

    await sync.writeDayTotals("ACTIVITY_STEPS", day, "UTC");
    expect(await live()).toBe(0);
    const file = new HealthConnectSink(prisma, user.id, "file-import");
    await file.writeDayTotals("ACTIVITY_STEPS", day, "UTC");
    expect(await live()).toBe(1);
  });
});
