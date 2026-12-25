/**
 * A history import announces no workout (years of them are not news), but the
 * phone's own copy is just as stale after it as after an hourly sync. The two
 * hung on one switch, so an Oura or Garmin history arrived without the phone
 * being told to reload.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { noteDataChanged, emitInsertedWorkoutArrival } = vi.hoisted(() => ({
  noteDataChanged: vi.fn(async () => {}),
  emitInsertedWorkoutArrival: vi.fn(async () => {}),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    // The settle passes around the write find nothing to move.
    $queryRaw: async () => [],
    workout: {
      createManyAndReturn: async () => [{ id: "w-1", startedAt: new Date(0) }],
    },
    workoutTombstone: { findMany: async () => [] },
  },
}));
vi.mock("@/lib/arrivals/workout-emit", () => ({ emitInsertedWorkoutArrival }));
vi.mock("@/lib/push-relay/data-changed", () => ({
  noteDataChanged,
  batchDataChanges: (run: () => unknown) => run(),
}));

import { upsertGarminWorkouts } from "@/lib/garmin/sync-workouts";
import { upsertOuraWorkouts } from "@/lib/oura/sync-workouts";

const row = {
  externalId: "w",
  sportType: "running",
  startedAt: new Date("2024-03-01T08:00:00Z"),
  endedAt: new Date("2024-03-01T09:00:00Z"),
  durationSec: 3600,
  totalEnergyKcal: null,
  totalDistanceM: null,
  metadata: {},
};
const WRITERS = {
  garmin: upsertGarminWorkouts,
  oura: upsertOuraWorkouts,
} as unknown as Record<
  string,
  (
    userId: string,
    rows: unknown[],
    opts: { emitArrivals?: boolean },
  ) => Promise<number>
>;

beforeEach(() => vi.clearAllMocks());

describe.each(Object.keys(WRITERS))("%s workouts", (source) => {
  it("a history import wakes the phone without announcing anything", async () => {
    await WRITERS[source]!("user-1", [row], { emitArrivals: false });
    await vi.waitFor(() =>
      expect(noteDataChanged).toHaveBeenCalledWith("user-1", ["workouts"]),
    );
    expect(emitInsertedWorkoutArrival).not.toHaveBeenCalled();
  });

  it("an hourly sync goes through the arrival, which wakes it itself", async () => {
    await WRITERS[source]!("user-1", [row], {});
    await vi.waitFor(() =>
      expect(emitInsertedWorkoutArrival).toHaveBeenCalledTimes(1),
    );
    expect(noteDataChanged).not.toHaveBeenCalled();
  });
});
