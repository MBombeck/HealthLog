/**
 * A workout whose heart-rate series or GPS track cannot be read is stored
 * without it (`POST /api/workouts/batch`, real Postgres).
 *
 * A phone moves on only when every entry of its batch is settled, so one
 * workout refused for its curve held back every later one. Pinned here: the
 * workout lands under a status every released app settles, the answer names
 * what was left out, nothing of a broken part is stored, and the part can be
 * sent again.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { contractExample } from "./contract-example";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => cookieJar.set(name, value),
      delete: (name: string) => cookieJar.delete(name),
    })),
  };
});

const prisma = getPrismaClient();

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const user = await prisma.user.create({
    data: {
      username: "omitted-parts",
      email: "omitted-parts@example.test",
      timezone: "UTC",
      storeWorkoutRoutes: true,
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

interface Entry {
  index: number;
  status: string;
  reason?: string;
  omitted?: string[];
}
interface Answer {
  inserted: number;
  duplicates: number;
  skipped: Array<{ index: number; reason: string }>;
  entries: Entry[];
}

/** One run on its own day, so no two entries are the same session. */
function run(externalId: string, day: number, extra: object = {}) {
  return {
    sportType: "running",
    startedAt: `2026-05-${day}T06:30:00.000Z`,
    endedAt: `2026-05-${day}T07:15:00.000Z`,
    source: "APPLE_HEALTH",
    externalId,
    ...extra,
  };
}

function curve(day: number, ...hr: number[]) {
  return hr.map((bpm, i) => ({
    t: `2026-05-${day}T06:30:${String(i * 5).padStart(2, "0")}.000Z`,
    hr: bpm,
  }));
}

function track(coordinates: number[][], timestamps?: object[]) {
  return {
    geometry: { type: "LineString", coordinates },
    ...(timestamps ? { sampleTimestamps: timestamps } : {}),
  };
}
const TRACK = track([
  [7.2162, 51.4818, 98],
  [7.2171, 51.4822, 104],
]);

async function post(
  workouts: object[],
  example?: string,
): Promise<{ status: number; data: Answer }> {
  const { POST } = await import("@/app/api/workouts/batch/route");
  const res = await POST(
    new NextRequest("http://localhost/api/workouts/batch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workouts }),
    }),
  );
  const body = (await res.json()) as { data: Answer };
  if (example) {
    contractExample(example, "request", { workouts });
    contractExample(example, "response", body);
  }
  return { status: res.status, data: body.data };
}

const stored = (externalId: string) =>
  prisma.workout.findFirstOrThrow({
    where: { externalId },
    include: { samples: true, route: true },
  });

/**
 * `WorkoutBatchAcceptance.isSettled` of the iPhone app 1.7.3 and 1.8.0: what
 * it takes as finished. Anything else holds the batch and all later ones.
 */
function settledForReleasedApps(entry: Entry): boolean {
  return (
    ["inserted", "duplicate", "enriched"].includes(entry.status) ||
    (entry.status === "skipped" && entry.reason === "deleted_in_healthlog")
  );
}

describe("a workout with a part that cannot be read", () => {
  it("is stored without its series, and every released app settles the batch", async () => {
    const res = await post(
      [
        run("hk-bad-curve", 11, {
          avgHeartRate: 148,
          totalDistanceM: 8200,
          samples: curve(11, 131, 310, 140),
          route: TRACK,
        }),
        run("hk-good", 12, { samples: curve(12, 120, 125) }),
      ],
      "workouts-batch.invalid-samples",
    );
    expect(res.status).toBe(200);
    expect(res.data.entries).toEqual([
      {
        index: 0,
        status: "inserted",
        reason: "invalid_samples",
        omitted: ["samples"],
      },
      { index: 1, status: "inserted" },
    ]);
    expect(res.data.entries.every(settledForReleasedApps)).toBe(true);
    expect(res.data).toMatchObject({ inserted: 2, duplicates: 0, skipped: [] });

    const workout = await stored("hk-bad-curve");
    // The readings that were fine are not kept as a curve of their own: a
    // curve with holes would read as the session's heart rate and, since the
    // first series stands, keep the whole one out.
    expect(workout.samples).toBeNull();
    expect(workout.route).not.toBeNull();
    expect(workout).toMatchObject({ avgHeartRate: 148, totalDistanceM: 8200 });
  });

  it("takes the curve when it is sent again", async () => {
    await post([run("hk-again", 11, { samples: curve(11, 131, 310) })]);
    const again = await post(
      [run("hk-again", 11, { samples: curve(11, 131, 139) })],
      "workouts-batch.samples-sent-again",
    );
    expect(again.data.entries).toEqual([{ index: 0, status: "enriched" }]);
    expect((await stored("hk-again")).samples?.samples).toEqual(
      curve(11, 131, 139),
    );

    // A stored curve is not touched by a broken one that comes later.
    const broken = await post(
      [run("hk-again", 11, { samples: curve(11, 5) })],
      "workouts-batch.stored-workout-invalid-samples",
    );
    expect(broken.data.entries).toEqual([
      {
        index: 0,
        status: "duplicate",
        reason: "invalid_samples",
        omitted: ["samples"],
      },
    ]);
    expect((await stored("hk-again")).samples?.sampleCount).toBe(2);
  });

  it("is stored without its track, and takes the track when it is sent again", async () => {
    const res = await post(
      [
        run("hk-bad-track", 11, {
          samples: curve(11, 120, 125),
          route: track([
            [7.2162, 51.4818],
            [7.2171, 151.4822],
          ]),
        }),
        // Fewer times than points: the track as a whole cannot be trusted.
        run("hk-short-times", 12, {
          route: track(
            [
              [7.2162, 51.4818],
              [7.2171, 51.4822],
            ],
            [{ t: "2026-05-12T06:30:00.000Z" }],
          ),
        }),
      ],
      "workouts-batch.invalid-route",
    );
    const left = { reason: "invalid_route", omitted: ["route"] };
    expect(res.status).toBe(200);
    expect(res.data.entries).toEqual([
      { index: 0, status: "inserted", ...left },
      { index: 1, status: "inserted", ...left },
    ]);
    expect(res.data.entries.every(settledForReleasedApps)).toBe(true);
    const workout = await stored("hk-bad-track");
    expect(workout.route).toBeNull();
    expect(workout.samples?.sampleCount).toBe(2);

    const again = await post([run("hk-bad-track", 11, { route: TRACK })]);
    expect(again.data.entries).toEqual([{ index: 0, status: "enriched" }]);
    expect((await stored("hk-bad-track")).route).not.toBeNull();
  });

  it("names every part it left out, and attaches the one that was fine", async () => {
    await post([run("hk-both", 11), run("hk-route-only", 12)]);
    const res = await post(
      [
        // The track's fault shows only once the series is out of the way.
        run("hk-both", 11, {
          samples: [],
          route: track(
            [
              [7.2162, 51.4818],
              [7.2171, 51.4822],
            ],
            [{ t: "2026-05-11T06:30:00.000Z" }],
          ),
        }),
        run("hk-route-only", 12, { samples: "none", route: TRACK }),
      ],
      "workouts-batch.invalid-samples-and-route",
    );
    expect(res.data.entries).toEqual([
      {
        index: 0,
        status: "duplicate",
        reason: "invalid_samples",
        omitted: ["samples", "route"],
      },
      {
        index: 1,
        status: "enriched",
        reason: "invalid_samples",
        omitted: ["samples"],
      },
    ]);
  });

  it("still refuses the batch when the workout itself cannot be read", async () => {
    const res = await post([
      run("hk-bad-field", 11, { avgHeartRate: 4000, samples: curve(11, 5) }),
    ]);
    expect(res.status).toBe(400);
    expect(await prisma.workout.count()).toBe(0);
  });

  it("keeps the reason of a refusal, not of the part", async () => {
    const res = await post([
      run("   ", 11, { samples: curve(11, 5) }),
      run("hk-ok", 12),
    ]);
    expect(res.data.entries[0]).toEqual({
      index: 0,
      status: "skipped",
      reason: "unstable_external_id",
    });
  });
});

/**
 * Before the omission rule a workout with a broken part never reached the
 * duplicate pick. It does now, so it must not cost its twin what the twin
 * brought: the phone takes `duplicate` as settled and never sends it again.
 */
describe("a twin in the same batch", () => {
  const BAD_CURVE = curve(11, 131, 310);
  const GOOD_CURVE = curve(11, 131, 139);
  const BAD_TRACK = track([
    [7.2162, 51.4818],
    [7.2171, 151.4822],
  ]);

  /** Every stored workout of the day the lists show, with its parts. */
  const rows = () =>
    prisma.workout.findMany({ include: { samples: true, route: true } });

  it("keeps its curve beside a re-sent session whose curve is broken", async () => {
    const res = await post(
      [
        run("hk-a", 11, { samples: BAD_CURVE }),
        run("hk-b", 11, { samples: GOOD_CURVE }),
      ],
      "workouts-batch.invalid-samples-beside-twin",
    );
    // The whole one is the one stored.
    expect(res.data.entries).toEqual([
      {
        index: 0,
        status: "duplicate",
        reason: "invalid_samples",
        omitted: ["samples"],
      },
      { index: 1, status: "inserted" },
    ]);
    const all = await rows();
    expect(all.map((w) => w.externalId)).toEqual(["hk-b"]);
    expect(all[0]!.samples?.samples).toEqual(GOOD_CURVE);
  });

  it("keeps its curve under the same external id", async () => {
    await post([
      run("hk-same", 11, { samples: BAD_CURVE }),
      run("hk-same", 11, { samples: GOOD_CURVE }),
    ]);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]!.samples?.samples).toEqual(GOOD_CURVE);
  });

  it("keeps its curve under the same external id with another end", async () => {
    // Another duration is another session to the pick, so both reach the
    // write and the unique key drops the second.
    await post([
      run("hk-same", 11, { samples: BAD_CURVE }),
      run("hk-same", 11, {
        endedAt: "2026-05-11T07:16:00.000Z",
        samples: GOOD_CURVE,
      }),
    ]);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]!.samples?.samples).toEqual(GOOD_CURVE);
  });

  it("gives its curve and track to the source that stays canonical", async () => {
    await post([
      run("hk-ladder", 11, { samples: BAD_CURVE }),
      run("hand-ladder", 11, {
        source: "MANUAL",
        startedAt: "2026-05-11T06:31:00.000Z",
        samples: GOOD_CURVE,
        route: TRACK,
      }),
    ]);
    const all = await rows();
    expect(all.map((w) => w.externalId)).toEqual(["hk-ladder"]);
    expect(all[0]!.samples?.samples).toEqual(GOOD_CURVE);
    expect(all[0]!.route).not.toBeNull();
    // The climb the track shows comes with it.
    expect(all[0]!.elevationM).toBe(6);
  });

  it.each([
    ["two ids", "hk-1", "hk-2"],
    ["one id", "hk-1", "hk-1"],
  ])("makes one whole workout of two halves (%s)", async (_, a, b) => {
    await post([
      run(a, 11, { samples: BAD_CURVE, route: TRACK }),
      run(b, 11, { samples: GOOD_CURVE, route: BAD_TRACK }),
    ]);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]!.samples?.samples).toEqual(GOOD_CURVE);
    expect(all[0]!.route).not.toBeNull();
  });

  it("gives both halves to a stored workout that has neither", async () => {
    await post([run("hk-stored", 11)]);
    await post([
      run("hk-stored", 11, { samples: BAD_CURVE, route: TRACK }),
      run("hk-stored", 11, { samples: GOOD_CURVE, route: BAD_TRACK }),
    ]);
    const workout = await stored("hk-stored");
    expect(workout.samples?.samples).toEqual(GOOD_CURVE);
    expect(workout.route).not.toBeNull();
  });

  it("leaves two sessions of one source apart", async () => {
    await post([
      run("hk-first", 11, {
        endedAt: "2026-05-11T06:33:00.000Z",
        samples: BAD_CURVE,
      }),
      run("hk-second", 11, {
        startedAt: "2026-05-11T06:34:00.000Z",
        samples: GOOD_CURVE,
      }),
    ]);
    expect((await stored("hk-first")).samples).toBeNull();
    expect((await stored("hk-second")).samples?.samples).toEqual(GOOD_CURVE);
  });
});

describe("a hand-entered workout sent again", () => {
  const ID = "manual:0f9e8d7c-1111-4222-8333-444455556667";
  const hand = (extra: object = {}) =>
    run(ID, 11, { source: "MANUAL", ...extra });
  const BAD_TRACK = track([
    [7.2162, 51.4818],
    [7.2171, 151.4822],
  ]);

  it("keeps the climb of its stored track when the new one is broken", async () => {
    await post([hand({ route: TRACK })]);
    expect((await stored(ID)).elevationM).toBe(6);

    const same = await post([hand({ route: BAD_TRACK })]);
    expect(same.data.entries).toEqual([
      {
        index: 0,
        status: "duplicate",
        reason: "invalid_route",
        omitted: ["route"],
      },
    ]);
    expect((await stored(ID)).elevationM).toBe(6);

    // An edit beside the broken track still lands, without the climb.
    const edited = await post([
      hand({ route: BAD_TRACK, totalDistanceM: 7000 }),
    ]);
    expect(edited.data.entries[0]).toMatchObject({ status: "updated" });
    expect(await stored(ID)).toMatchObject({
      elevationM: 6,
      totalDistanceM: 7000,
    });

    // A climb the sender names itself is an edit like any other.
    await post([
      hand({ route: BAD_TRACK, totalDistanceM: 7000, elevationM: 9 }),
    ]);
    expect((await stored(ID)).elevationM).toBe(9);
  });

  it("takes the curve and the track it was stored without", async () => {
    await post([hand({ samples: curve(11, 131, 310), route: BAD_TRACK })]);
    const again = await post([
      hand({ samples: curve(11, 131, 139), route: TRACK }),
    ]);
    expect(again.data.entries).toEqual([{ index: 0, status: "enriched" }]);
    expect(again.data).toMatchObject({ inserted: 0, duplicates: 1 });
    const workout = await stored(ID);
    expect(workout.samples?.samples).toEqual(curve(11, 131, 139));
    expect(workout.route).not.toBeNull();
    expect(workout.elevationM).toBe(6);
  });

  it("takes them beside an edit, as one updated entry", async () => {
    await post([hand({ samples: curve(11, 131, 310) })]);
    const again = await post([
      hand({ samples: curve(11, 131, 139), totalDistanceM: 7000 }),
    ]);
    expect(again.data.entries).toEqual([{ index: 0, status: "updated" }]);
    expect(again.data).toMatchObject({ inserted: 0, duplicates: 1 });
    const workout = await stored(ID);
    expect(workout.totalDistanceM).toBe(7000);
    expect(workout.samples?.samples).toEqual(curve(11, 131, 139));
  });
});
