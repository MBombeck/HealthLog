import { describe, expect, it } from "vitest";

import { mapLiveRecord } from "../records";
import { mapWorkoutDetail, workoutTotalsColumns } from "../workout-detail";
import { HC_SYNC_CAPABILITIES } from "@/lib/health-connect/state";
import { hcRecordSchema } from "@/lib/validations/health-connect-sync";

const ID = "6b1f0c2e-1a2b-4c3d-8e9f-0123456789ab";
const at = (s: number) =>
  new Date(Date.parse("2026-12-01T07:00:00Z") + s * 1000).toISOString();

const session = (extra: Record<string, unknown> = {}) => ({
  id: ID,
  type: "ExerciseSessionRecord",
  start: at(0),
  end: at(1800),
  exerciseType: 56,
  ...extra,
});

const FULL = {
  totals: {
    energyKcal: 312.5,
    distanceM: 5012.4,
    steps: 5400,
    elevationM: 41.2,
    heartRateMin: 92.4,
    heartRateAvg: 141.6,
    heartRateMax: 171.5,
    pauseSec: 120,
  },
  samples: [
    { time: at(60), bpm: 131 },
    { time: at(0), bpm: 98.6 },
    { time: at(90), bpm: 12 },
  ],
  route: [
    { time: at(60), lat: 51.481, lon: 7.212 },
    { time: at(0), lat: 51.48, lon: 7.21 },
  ],
};

describe("workout-detail wire", () => {
  it("is announced in state", () => {
    expect(HC_SYNC_CAPABILITIES).toContain("workout-detail");
  });

  it("accepts the full shape", () => {
    expect(hcRecordSchema.safeParse(session(FULL)).success).toBe(true);
  });

  it("refuses an unknown key in totals, a sample or a route point", () => {
    for (const bad of [
      { totals: { energyKcal: 1, laps: 2 } },
      { samples: [{ time: at(0), bpm: 90, power: 200 }] },
      { route: [{ time: at(0), lat: 1, lon: 1, speed: 3 }] },
      { segments: [] },
    ]) {
      expect(hcRecordSchema.safeParse(session(bad)).success).toBe(false);
    }
  });

  it("holds the caps", () => {
    const points = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ time: at(i), bpm: 100 }));
    expect(
      hcRecordSchema.safeParse(session({ samples: points(2500) })).success,
    ).toBe(true);
    expect(
      hcRecordSchema.safeParse(session({ samples: points(2501) })).success,
    ).toBe(false);
    for (const bad of [
      { totals: { energyKcal: 100_001 } },
      { totals: { steps: 1.5 } },
      { totals: { heartRateMax: 301 } },
      { totals: { pauseSec: 7 * 86_400 + 1 } },
      { samples: [{ time: at(0), bpm: 301 }] },
      { route: [{ time: at(0), lat: 91, lon: 0 }] },
      { route: [{ time: at(0), lat: 0, lon: 0, alt: 10_001 }] },
    ]) {
      expect(hcRecordSchema.safeParse(session(bad)).success).toBe(false);
    }
  });
});

describe("mapWorkoutDetail", () => {
  it("is absent on a session without detail", () => {
    const mapped = mapLiveRecord(hcRecordSchema.parse(session()), "UTC");
    expect(mapped.kind === "workout" && mapped.workout.detail).toBe(undefined);
  });

  it("maps totals onto the columns, sorts the curve, builds the route", () => {
    const r = hcRecordSchema.parse(session(FULL));
    if (r.type !== "ExerciseSessionRecord") throw new Error("type");
    const detail = mapWorkoutDetail(r)!;
    expect(detail.totals).toEqual({
      totalEnergyKcal: 312.5,
      totalDistanceM: 5012.4,
      stepCount: 5400,
      elevationM: 41.2,
      minHeartRate: 92,
      avgHeartRate: 142,
      maxHeartRate: 172,
      pauseDurationSec: 120,
    });
    // Below the series floor is left out, as the iPhone's series is.
    expect(detail.samples).toEqual([
      { t: at(0), hr: 99 },
      { t: at(60), hr: 131 },
    ]);
    expect(detail.route).toEqual({
      geometry: {
        type: "LineString",
        coordinates: [
          [7.21, 51.48],
          [7.212, 51.481],
        ],
      },
      sampleTimestamps: [{ t: at(0) }, { t: at(60) }],
    });
  });

  it("drops curve and route points outside the session window", () => {
    const r = hcRecordSchema.parse(
      session({
        samples: [
          { time: at(-7200), bpm: 150 },
          { time: at(-60), bpm: 101 },
          { time: at(600), bpm: 140 },
          { time: at(1860), bpm: 102 },
          { time: at(1861), bpm: 150 },
          { time: at(9000), bpm: 150 },
        ],
        route: [
          { time: at(-7200), lat: 52, lon: 8 },
          { time: at(0), lat: 51.48, lon: 7.21 },
          { time: at(600), lat: 51.481, lon: 7.212 },
          { time: at(9000), lat: 52, lon: 8 },
        ],
      }),
    );
    if (r.type !== "ExerciseSessionRecord") throw new Error("type");
    const detail = mapWorkoutDetail(r)!;
    expect(detail.samples!.map((s) => s.hr)).toEqual([101, 140, 102]);
    expect(detail.route!.sampleTimestamps).toEqual([
      { t: at(0) },
      { t: at(600) },
    ]);
  });

  it("keeps only the totals sent", () => {
    const r = hcRecordSchema.parse(session({ totals: { steps: 10 } }));
    if (r.type !== "ExerciseSessionRecord") throw new Error("type");
    expect(mapWorkoutDetail(r)).toEqual({ totals: { stepCount: 10 } });
  });

  it("takes the climb from a kept route when the totals have none", () => {
    const detail = {
      route: {
        geometry: {
          type: "LineString" as const,
          coordinates: [
            [7.21, 51.48, 90],
            [7.212, 51.481, 140],
          ],
        },
        sampleTimestamps: null,
      },
    };
    expect(workoutTotalsColumns(detail, false).elevationM).toBeUndefined();
    expect(workoutTotalsColumns(detail, true).elevationM).toBeGreaterThan(0);
    expect(
      workoutTotalsColumns({ ...detail, totals: { elevationM: 3 } }, true)
        .elevationM,
    ).toBe(3);
  });
});
