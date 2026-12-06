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
 *     back with the next sync.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { deleteWorkout } from "@/lib/workouts/delete-workout";
import { deleteSourceWorkouts } from "@/lib/workouts/delete-by-external-ids";
import { upsertGarminWorkouts } from "@/lib/garmin/sync-workouts";
import { HealthConnectSink } from "@/lib/import/health-connect/sink";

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
    const sink = new HealthConnectSink(prisma, user.id);
    const session = (externalId: string) => ({
      uuid: externalId.slice(3),
      externalId,
      exerciseType: 56,
      start: START.getTime(),
      end: END.getTime(),
      origin: null,
    });

    expect(
      await sink.writeWorkouts([session("hc:a"), session("hc:b")]),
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
      await sink.writeWorkouts([session("hc:a"), session("hc:b")]),
    ).toEqual([
      { status: "skipped", reason: "deleted_in_healthlog" },
      { status: "inserted" },
    ]);
  });
});
