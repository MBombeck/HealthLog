/**
 * A Health Connect exercise session with its totals, heart-rate curve and
 * route (`workout-detail`), against a real Postgres.
 *
 * Pinned here: the totals land on the workout's columns, the curve on one
 * `WorkoutSamples` row and the route on one sealed `WorkoutRoute` row, the
 * route only while the account keeps routes; a session sent again answers
 * `updated` when its detail changed and `unchanged` when not; a session
 * without detail lands as before; the delete takes curve and route with it;
 * and curve and route points count toward the batch's sample cap.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { callRoute, anonymous } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { contractExample } from "./contract-example";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { GET as readState } from "@/app/api/health-connect/state/route";
import { POST as postBatch } from "@/app/api/health-connect/batch/route";
import { readRouteGeometry } from "@/lib/workouts/route-geometry-cipher";
import { hcStateResultSchema } from "@/lib/validations/health-connect-sync";
import { rememberDeletedWorkout } from "@/lib/workouts/tombstones";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

type Result = {
  kind: string;
  index: number;
  status: string;
  reason?: string;
  omitted?: string[];
};

interface Paired {
  userId: string;
  auth: {
    kind: "bearer";
    userId: string;
    token: string;
    tokenId: string;
    permissions: string[];
  };
}

async function pairDevice(keepRoutes: boolean): Promise<Paired> {
  const prisma = getPrismaClient();
  const user = await makeUser({ timezone: "Europe/Berlin" });
  await prisma.user.update({
    where: { id: user.id },
    data: { storeWorkoutRoutes: keepRoutes },
  });
  const session = await makeSession(user);
  const minted = await callRoute<{ code: string }>(mintPairing, {
    method: "POST",
    route: "/api/health-connect/pairing",
    auth: session,
  });
  const paired = await callRoute<{ token: string }>(pair, {
    method: "POST",
    route: "/api/health-connect/pair",
    auth: anonymous,
    body: {
      code: minted.data.code,
      installId: "install-0123456789abcdef",
      deviceModel: "Pixel 8",
      appVersion: "0.4.0",
    },
  });
  expect(paired.status).toBe(200);
  const row = await prisma.apiToken.findFirstOrThrow({
    where: {
      userId: user.id,
      revoked: false,
      permissions: { has: "health-connect:write" },
    },
  });
  return {
    userId: user.id,
    auth: {
      kind: "bearer",
      userId: user.id,
      token: paired.data.token,
      tokenId: row.id,
      permissions: row.permissions,
    },
  };
}

let keySeq = 0;
function send(p: Paired, body: Record<string, unknown>) {
  return callRoute<{ accepted: number; results: Result[] }>(postBatch, {
    method: "POST",
    route: "/api/health-connect/batch",
    auth: p.auth,
    headers: { "Idempotency-Key": `detail-key-${++keySeq}-${Date.now()}` },
    body,
  });
}

const ID = "0000abcd-aaaa-4bbb-8ccc-00000000abcd";
const START = Date.parse("2026-12-01T07:00:00Z");
const END = START + 30 * 60_000;
const at = (s: number) => new Date(START + s * 1000).toISOString();

const TOTALS = {
  energyKcal: 312.5,
  distanceM: 5012.4,
  steps: 5400,
  elevationM: 41.2,
  heartRateMin: 92.4,
  heartRateAvg: 141.6,
  heartRateMax: 171.5,
  pauseSec: 120,
};
// Out of order on purpose: the stored curve is sorted.
const SAMPLES = [
  { time: at(60), bpm: 131 },
  { time: at(0), bpm: 98.6 },
  { time: at(120), bpm: 150 },
];
const ROUTE = [
  { time: at(0), lat: 51.48, lon: 7.21, alt: 90 },
  { time: at(60), lat: 51.481, lon: 7.212, alt: 95 },
  { time: at(120), lat: 51.482, lon: 7.214, alt: 101 },
];

function session(extra: Record<string, unknown> = {}) {
  return {
    id: ID,
    type: "ExerciseSessionRecord",
    package: "com.example.watch",
    start: new Date(START).toISOString(),
    end: new Date(END).toISOString(),
    exerciseType: 56,
    ...extra,
  };
}

async function stored(userId: string) {
  return getPrismaClient().workout.findFirstOrThrow({
    where: { userId, source: "HEALTH_CONNECT" },
    include: { samples: true, route: true },
  });
}

describe("health connect workout detail", () => {
  it("announces the capability", async () => {
    const p = await pairDevice(false);
    const res = await callRoute<{ capabilities: string[] }>(readState, {
      method: "GET",
      route: "/api/health-connect/state",
      auth: p.auth,
    });
    expect(res.status).toBe(200);
    expect(res.data.capabilities).toContain("workout-detail");
  });

  it.each([true, false])(
    "says whether the account keeps routes: %s",
    async (keeps) => {
      const p = await pairDevice(keeps);
      const state = async () =>
        hcStateResultSchema.parse(
          (
            await callRoute(readState, {
              method: "GET",
              route: "/api/health-connect/state",
              auth: p.auth,
            })
          ).data,
        );
      expect((await state()).storesRoutes).toBe(keeps);
      // The switch in Settings counts from the next read on.
      await getPrismaClient().user.update({
        where: { id: p.userId },
        data: { storeWorkoutRoutes: !keeps },
      });
      expect((await state()).storesRoutes).toBe(!keeps);
    },
  );

  it("lands totals, one curve and one sealed route", async () => {
    const p = await pairDevice(true);
    const res = await send(p, {
      phase: "live",
      records: [session({ totals: TOTALS, samples: SAMPLES, route: ROUTE })],
    });
    expect(res.status).toBe(200);
    expect(res.data.results[0]).toMatchObject({ status: "inserted" });
    const w = await stored(p.userId);
    expect(w).toMatchObject({
      totalEnergyKcal: 312.5,
      totalDistanceM: 5012.4,
      stepCount: 5400,
      elevationM: 41.2,
      minHeartRate: 92,
      avgHeartRate: 142,
      maxHeartRate: 172,
      pauseDurationSec: 120,
    });
    expect(w.samples?.sampleCount).toBe(3);
    expect(w.samples?.samples).toEqual([
      { t: at(0), hr: 99 },
      { t: at(60), hr: 131 },
      { t: at(120), hr: 150 },
    ]);
    expect(w.route?.geometry).toBeNull();
    expect(readRouteGeometry(w.route!)).toEqual({
      type: "LineString",
      coordinates: [
        [7.21, 51.48, 90],
        [7.212, 51.481, 95],
        [7.214, 51.482, 101],
      ],
    });
    expect(w.route?.sampleTimestamps).toEqual([
      { t: at(0) },
      { t: at(60) },
      { t: at(120) },
    ]);
  });

  it("drops the route while the account keeps none", async () => {
    const p = await pairDevice(false);
    const res = await send(p, {
      phase: "live",
      records: [session({ totals: TOTALS, samples: SAMPLES, route: ROUTE })],
    });
    expect(res.data.results[0]).toMatchObject({ status: "inserted" });
    const w = await stored(p.userId);
    expect(w.route).toBeNull();
    expect(w.samples?.sampleCount).toBe(3);
    expect(await getPrismaClient().workoutRoute.count()).toBe(0);
  });

  it("answers updated on changed detail and unchanged on the same", async () => {
    const p = await pairDevice(true);
    const full = { totals: TOTALS, samples: SAMPLES, route: ROUTE };
    await send(p, { phase: "live", records: [session(full)] });

    const same = await send(p, { phase: "live", records: [session(full)] });
    expect(same.data.results[0]).toMatchObject({ status: "unchanged" });

    const changed = await send(p, {
      phase: "live",
      records: [
        session({
          totals: { energyKcal: 330 },
          samples: [{ time: at(30), bpm: 120 }],
          route: ROUTE.slice(0, 2),
        }),
      ],
    });
    expect(changed.data.results[0]).toMatchObject({ status: "updated" });
    const w = await stored(p.userId);
    // Only the keys sent move; the rest stays.
    expect(w.totalEnergyKcal).toBe(330);
    expect(w.totalDistanceM).toBe(5012.4);
    expect(w.samples?.samples).toEqual([{ t: at(30), hr: 120 }]);
    expect(w.samples?.sampleCount).toBe(1);
    expect(
      (readRouteGeometry(w.route!) as { coordinates: unknown[] }).coordinates,
    ).toHaveLength(2);
    expect(await getPrismaClient().workoutSamples.count()).toBe(1);
    expect(await getPrismaClient().workoutRoute.count()).toBe(1);

    // An earlier app sends the bare session: nothing stored moves.
    const bare = await send(p, { phase: "live", records: [session()] });
    expect(bare.data.results[0]).toMatchObject({ status: "unchanged" });
    expect((await stored(p.userId)).totalEnergyKcal).toBe(330);
  });

  it("stores a session without the parts it cannot read, and keeps what is stored of them", async () => {
    const p = await pairDevice(true);
    const body = {
      phase: "live",
      records: [
        session({
          totals: TOTALS,
          samples: [...SAMPLES, { time: at(180), bpm: 400 }],
          route: [...ROUTE, { time: at(180), lat: 151.4, lon: 7.2 }],
        }),
      ],
    };
    const res = await send(p, body);
    expect(res.data.results).toEqual([
      {
        kind: "record",
        index: 0,
        status: "inserted",
        reason: "invalid_samples",
        omitted: ["samples", "route"],
      },
    ]);
    contractExample("health-connect-batch.invalid-parts", "request", body);
    contractExample("health-connect-batch.invalid-parts", "response", {
      data: res.data,
      error: null,
    });
    const first = await stored(p.userId);
    expect(first).toMatchObject({
      stepCount: 5400,
      samples: null,
      route: null,
    });

    // Sent again whole it takes both; a later broken one replaces neither.
    const whole = { samples: SAMPLES, route: ROUTE };
    const again = await send(p, { phase: "live", records: [session(whole)] });
    expect(again.data.results[0]).toEqual({
      kind: "record",
      index: 0,
      status: "updated",
    });
    const broken = await send(p, {
      phase: "live",
      records: [
        session({
          samples: [{ time: at(0), bpm: 400 }],
          totals: { steps: -1 },
        }),
      ],
    });
    expect(broken.data.results[0]).toMatchObject({
      status: "unchanged",
      reason: "invalid_samples",
      omitted: ["samples", "totals"],
    });
    const w = await stored(p.userId);
    expect(w.samples?.sampleCount).toBe(3);
    expect(w.route).not.toBeNull();
    expect(w.stepCount).toBe(5400);

    // A session that is wrong itself is still refused.
    const bad = await send(p, {
      phase: "live",
      records: [session({ exerciseType: -1, samples: [{ bpm: 1 }] })],
    });
    expect(bad.data.results[0]).toMatchObject({
      status: "rejected",
      reason: "malformed",
    });
  });

  it("lands a session without detail as before", async () => {
    const p = await pairDevice(true);
    const res = await send(p, { phase: "live", records: [session()] });
    expect(res.data.results[0]).toMatchObject({ status: "inserted" });
    const w = await stored(p.userId);
    expect(w).toMatchObject({
      totalEnergyKcal: null,
      totalDistanceM: null,
      stepCount: null,
      elevationM: null,
      avgHeartRate: null,
      pauseDurationSec: null,
      samples: null,
      route: null,
    });
  });

  it("takes curve and route with the session's delete", async () => {
    const p = await pairDevice(true);
    await send(p, {
      phase: "live",
      records: [session({ samples: SAMPLES, route: ROUTE })],
    });
    expect(await getPrismaClient().workoutSamples.count()).toBe(1);
    expect(await getPrismaClient().workoutRoute.count()).toBe(1);
    const del = await send(p, { phase: "live", deletes: [ID] });
    expect(del.data.results[0]).toMatchObject({ status: "deleted" });
    expect(await getPrismaClient().workout.count()).toBe(0);
    expect(await getPrismaClient().workoutSamples.count()).toBe(0);
    expect(await getPrismaClient().workoutRoute.count()).toBe(0);
  });

  it("keeps a session deleted in HealthLog out, detail included", async () => {
    const p = await pairDevice(true);
    await send(p, { phase: "live", records: [session()] });
    const w = await stored(p.userId);
    await rememberDeletedWorkout(getPrismaClient(), p.userId, w);
    await getPrismaClient().workout.delete({ where: { id: w.id } });
    const again = await send(p, {
      phase: "live",
      records: [session({ totals: TOTALS, samples: SAMPLES, route: ROUTE })],
    });
    expect(again.data.results[0]).toMatchObject({
      status: "skipped",
      reason: "deleted_in_healthlog",
    });
    expect(await getPrismaClient().workoutSamples.count()).toBe(0);
    expect(await getPrismaClient().workoutRoute.count()).toBe(0);
  });

  it("counts curve and route points toward the batch's sample cap", async () => {
    const p = await pairDevice(true);
    const points = (n: number, offset: number) =>
      Array.from({ length: n }, (_, i) => ({ time: at(i + offset) }));
    const res = await send(p, {
      phase: "live",
      records: [
        session({
          samples: points(2500, 0).map((s) => ({ ...s, bpm: 120 })),
          route: points(2500, 0).map((s) => ({ ...s, lat: 51.4, lon: 7.2 })),
        }),
        {
          id: "0000abce-aaaa-4bbb-8ccc-00000000abce",
          type: "HeartRateRecord",
          start: new Date(START).toISOString(),
          end: new Date(END).toISOString(),
          samples: [{ time: at(1), bpm: 100 }],
        },
      ],
    });
    expect(res.status).toBe(422);
    expect(res.meta?.errorCode).toBe("health-connect.batch.too_large");
    expect(await getPrismaClient().workout.count()).toBe(0);
  });
});
