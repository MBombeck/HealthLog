/**
 * What an iPhone app hears about a workout the database refuses
 * (`POST /api/workouts/batch`, real Postgres).
 *
 * The app moves on only when every entry of its page is settled. Builds that
 * do not know the reason `unwritable` take `skipped` as unfinished and send
 * the same page again without end, so they hear `duplicate`, with the reason
 * beside it. A build that names the reason in `X-HealthLog-Final-Reasons`,
 * and every other client, hears `skipped`.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { POST } from "@/app/api/workouts/batch/route";
import { annotate } from "@/lib/logging/context";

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
vi.mock("@/lib/logging/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/logging/context")>();
  return { ...actual, annotate: vi.fn(actual.annotate) };
});

const prisma = getPrismaClient();
const IPHONE = { "user-agent": "HealthLog-iOS/1.7.3 (dev.healthlog.app)" };
const REASONS = "x-healthlog-final-reasons";

/** The database takes no workout whose external id starts `hk-refused`. */
async function refuse() {
  await prisma.$executeRawUnsafe(`
    CREATE FUNCTION test_refuse_workout() RETURNS trigger
    LANGUAGE plpgsql AS $fn$
    BEGIN
      IF NEW.external_id LIKE 'hk-refused%' THEN
        RAISE EXCEPTION 'refused' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END $fn$`);
  await prisma.$executeRawUnsafe(
    `CREATE TRIGGER test_refuse_workout BEFORE INSERT OR UPDATE ON "workouts"
       FOR EACH ROW EXECUTE FUNCTION test_refuse_workout()`,
  );
}
const allow = () =>
  prisma.$executeRawUnsafe(
    `DROP FUNCTION IF EXISTS test_refuse_workout CASCADE`,
  );

beforeEach(async () => {
  await allow();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  vi.mocked(annotate).mockClear();
  const user = await prisma.user.create({
    data: {
      username: "older-apps",
      email: "older-apps@example.test",
      timezone: "UTC",
      storeWorkoutRoutes: true,
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});
afterEach(async () => {
  await allow();
});

interface Entry {
  index: number;
  status: string;
  reason?: string;
  workoutStored?: boolean;
  omitted?: string[];
}
interface Answer {
  processed: number;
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

async function post(
  workouts: object[],
  headers: Record<string, string>,
  example?: string,
): Promise<Answer> {
  const res = await POST(
    new NextRequest("http://localhost/api/workouts/batch", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ workouts }),
    }),
  );
  expect(res.status).toBe(200);
  const body = (await res.json()) as { data: Answer };
  if (example) {
    contractExample(example, "request", { headers, body: { workouts } });
    contractExample(example, "response", body);
  }
  return body.data;
}

/** The wide event's figures of the request, all `annotate` calls together. */
const logged = () =>
  Object.assign(
    {},
    ...vi.mocked(annotate).mock.calls.map(([fields]) => fields.meta ?? {}),
  ) as Record<string, unknown>;

/** The figures of the request's audit row. */
async function audited() {
  const row = await prisma.auditLog.findFirstOrThrow({
    where: { action: "workout.batch.ingest" },
    orderBy: { createdAt: "desc" },
  });
  return JSON.parse(row.details!) as Record<string, unknown>;
}

/** `WorkoutBatchAcceptance.isSettled` up to 1.7.4 and 1.8.0 build 368. */
const settledForReleasedApps = (entry: Entry) =>
  ["inserted", "duplicate", "enriched"].includes(entry.status) ||
  (entry.status === "skipped" && entry.reason === "deleted_in_healthlog");

describe("a workout the database refuses", () => {
  const page = [run("hk-refused", 11), run("hk-fine", 12)];

  it("is a duplicate with its reason for an app that does not know it", async () => {
    await refuse();
    const data = await post(
      page,
      IPHONE,
      "workouts-batch.unwritable-older-app",
    );
    expect(data).toEqual({
      processed: 2,
      inserted: 1,
      duplicates: 1,
      skipped: [],
      // Exactly these fields: nothing names a stored row that does not exist.
      entries: [
        {
          index: 0,
          status: "duplicate",
          reason: "unwritable",
          workoutStored: false,
        },
        { index: 1, status: "inserted" },
      ],
    });
    expect(data.entries.every(settledForReleasedApps)).toBe(true);
    expect(await prisma.workout.count()).toBe(1);
    expect(logged()).toMatchObject({
      skipped: 1,
      unwritable: 1,
      client_build: "ios/1.7.3",
      told_duplicate: 1,
    });
    expect(await audited()).toMatchObject({
      inserted: 1,
      skipped: 1,
      unwritable: 1,
      client_build: "ios/1.7.3",
      told_duplicate: 1,
    });
  });

  it.each([
    [
      "an app that names it",
      { ...IPHONE, [REASONS]: "unwritable" },
      "workouts-batch.unwritable-named",
    ],
    [
      "an app that names it among others, in any case",
      { ...IPHONE, [REASONS]: "something_new , UnWritable" },
      undefined,
    ],
    ["another client", { "user-agent": "HealthBridge/2.0" }, undefined],
    ["the web", { "user-agent": "Mozilla/5.0 Safari/605.1.15" }, undefined],
    ["a client without a name", {}, undefined],
  ])("is skipped for %s", async (_, headers, example) => {
    await refuse();
    const data = await post(page, headers, example);
    expect(data).toEqual({
      processed: 2,
      inserted: 1,
      duplicates: 0,
      skipped: [{ index: 0, reason: "unwritable" }],
      entries: [
        {
          index: 0,
          status: "skipped",
          reason: "unwritable",
          workoutStored: false,
        },
        { index: 1, status: "inserted" },
      ],
    });
    expect(logged()).toMatchObject({
      skipped: 1,
      unwritable: 1,
      told_duplicate: 0,
    });
    expect(await audited()).toMatchObject({
      skipped: 1,
      unwritable: 1,
      told_duplicate: 0,
    });
  });

  it("is a duplicate for an app whose header names other reasons only", async () => {
    await refuse();
    const data = await post(page, { ...IPHONE, [REASONS]: "something_new,," });
    expect(data.entries[0]).toEqual({
      index: 0,
      status: "duplicate",
      reason: "unwritable",
      workoutStored: false,
    });
  });

  it("leaves a reason these apps had before 1.51 alone", async () => {
    const data = await post([run("   ", 11), run("hk-fine", 12)], IPHONE);
    expect(data.entries[0]).toEqual({
      index: 0,
      status: "skipped",
      reason: "unstable_external_id",
    });
    expect(data.skipped).toHaveLength(1);
  });
});

/**
 * `workoutStored` beside `unwritable`: whether a workout is there under the
 * entry's id, so the app knows if only a later part is missing.
 */
describe("a refused entry says whether its workout is stored", () => {
  /** The database takes no curve, or no workout of 7000 metres. */
  async function refuseChange(table: "workout_samples" | "workouts") {
    const when = table === "workouts" ? "NEW.total_distance_m = 7000" : "true";
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION test_refuse_workout() RETURNS trigger
      LANGUAGE plpgsql AS $fn$
      BEGIN
        IF ${when} THEN
          RAISE EXCEPTION 'refused' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END $fn$`);
    await prisma.$executeRawUnsafe(
      `CREATE TRIGGER test_refuse_workout BEFORE INSERT OR UPDATE ON "${table}"
         FOR EACH ROW EXECUTE FUNCTION test_refuse_workout()`,
    );
  }
  const curve = [
    { t: "2026-05-11T06:30:00.000Z", hr: 120 },
    { t: "2026-05-11T06:30:05.000Z", hr: 125 },
  ];
  const HAND = "manual:0f9e8d7c-1111-4222-8333-444455556671";
  /** Refused by its content: Postgres stores no NUL in a JSON column. */
  const NUL = { metadata: { note: "a\u0000b" } };

  const callers = [
    { who: "an older app", headers: IPHONE, status: "duplicate" },
    {
      who: "an app that names the reason",
      headers: { ...IPHONE, [REASONS]: "unwritable" },
      status: "skipped",
    },
  ];

  it.each(callers)("no, for a new workout, to $who", async (c) => {
    await refuse();
    const data = await post([run("hk-refused", 11)], c.headers);
    expect(data.entries).toEqual([
      {
        index: 0,
        status: c.status,
        reason: "unwritable",
        workoutStored: false,
      },
    ]);
  });

  it.each(callers)("yes, when a curve is refused, to $who", async (c) => {
    await post([run("hk-stored", 11)], {});
    await refuseChange("workout_samples");
    const data = await post(
      [run("hk-stored", 11, { samples: curve })],
      c.headers,
      c.status === "skipped"
        ? "workouts-batch.unwritable-part-named"
        : "workouts-batch.unwritable-part-older-app",
    );
    expect(data.entries).toEqual([
      { index: 0, status: c.status, reason: "unwritable", workoutStored: true },
    ]);
  });

  it.each(callers)("yes, when an edit is refused, to $who", async (c) => {
    const hand = { source: "MANUAL", totalDistanceM: 5000 };
    await post([run(HAND, 11, hand)], {});
    await refuseChange("workouts");
    const data = await post(
      [run(HAND, 11, { ...hand, totalDistanceM: 7000 })],
      c.headers,
    );
    expect(data.entries).toEqual([
      { index: 0, status: c.status, reason: "unwritable", workoutStored: true },
    ]);
  });

  it("yes, when another entry of the batch stored it under the same id", async () => {
    const data = await post([run("hk-a", 11, NUL), run("hk-a", 12)], IPHONE);
    expect(data.entries).toEqual([
      {
        index: 0,
        status: "duplicate",
        reason: "unwritable",
        workoutStored: true,
      },
      { index: 1, status: "inserted" },
    ]);
  });

  it("no, for one without an id beside a stored one", async () => {
    const { externalId: _none, ...bare } = run("unused", 12, NUL);
    const data = await post([run("hk-a", 11), bare], IPHONE);
    expect(data.entries[1]).toEqual({
      index: 1,
      status: "duplicate",
      reason: "unwritable",
      workoutStored: false,
    });
  });

  it("nothing about any other entry", async () => {
    await post([run("hk-stored", 11)], {});
    const data = await post(
      [run("hk-stored", 11), run("hk-new", 12), run("   ", 13)],
      IPHONE,
    );
    for (const entry of data.entries) {
      expect(entry).not.toHaveProperty("workoutStored");
    }
  });
});

describe("the entries of an answer", () => {
  it("say `updated` for a hand-entered workout only", async () => {
    // The prefix alone does not make an Apple Health workout hand-entered.
    const ids = ["hk-synced", "manual:0f9e8d7c-1111-4222-8333-444455556669"];
    const send = (source: string, distance: number) =>
      post(
        ids.map((id, i) =>
          run(id, 11 + i, { source, totalDistanceM: distance }),
        ),
        IPHONE,
      );
    await send("APPLE_HEALTH", 5000);
    expect((await send("APPLE_HEALTH", 7000)).entries).toEqual([
      { index: 0, status: "duplicate" },
      { index: 1, status: "duplicate" },
    ]);
    expect(
      await prisma.workout.count({ where: { totalDistanceM: 5000 } }),
    ).toBe(2);

    await prisma.workout.deleteMany();
    await send("MANUAL", 5000);
    expect((await send("MANUAL", 7000)).entries).toEqual([
      { index: 0, status: "duplicate" },
      { index: 1, status: "updated" },
    ]);
  });

  it.each([
    ["an older app", IPHONE],
    ["a client that reads every reason", { [REASONS]: "unwritable" }],
  ])("name every index sent once, to %s", async (_, headers) => {
    const curve = (day: number, bpm: number) => [
      { t: `2026-05-${day}T06:30:00.000Z`, hr: bpm },
      { t: `2026-05-${day}T06:30:05.000Z`, hr: 120 },
    ];
    const hand = "manual:0f9e8d7c-1111-4222-8333-444455556670";
    await post(
      [
        run("hk-stored", 13),
        run(hand, 14, { source: "MANUAL", totalDistanceM: 5000 }),
        run("hk-deleted", 15),
      ],
      {},
    );
    const deleted = await prisma.workout.findFirstOrThrow({
      where: { externalId: "hk-deleted" },
    });
    await prisma.workoutTombstone.create({
      data: {
        userId: deleted.userId,
        source: deleted.source,
        externalId: "hk-deleted",
      },
    });
    await prisma.workout.delete({ where: { id: deleted.id } });
    await refuse();

    const page = [
      run("hk-refused-1", 11),
      run("hk-new", 12, { samples: curve(12, 310) }),
      run("hk-new-again", 12, { samples: curve(12, 130) }),
      run("hk-new", 12),
      run("hk-stored", 13, { samples: curve(13, 130) }),
      run("hk-stored", 13),
      run(hand, 14, {
        source: "MANUAL",
        totalDistanceM: 7000,
        samples: curve(14, 130),
      }),
      run("hk-deleted", 15),
      run("   ", 16),
      // Refused, and so is the one kept out for it.
      run("hk-refused-2", 17, { samples: curve(17, 130) }),
      run("hk-refused-3", 17),
      run("hk-last", 18),
    ];
    const data = await post(page, headers);
    expect(data.entries.map((e) => e.index)).toEqual(page.map((_e, i) => i));
    expect(data.processed).toBe(page.length);
    expect(data.inserted + data.duplicates + data.skipped.length).toBe(
      page.length,
    );
    expect(data.skipped).toEqual(
      data.entries
        .filter((e) => e.status === "skipped")
        .map((e) => ({ index: e.index, reason: e.reason })),
    );
    expect(
      data.entries.filter((e) => e.reason === "unwritable").map((e) => e.index),
    ).toEqual([0, 9, 10]);
  });
});
