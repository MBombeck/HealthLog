/**
 * What a phone is told when its batch meets a busy database, for every route
 * a phone sends batches to (`phone-batch-cases.ts`).
 *
 * The iPhone and the Android app drop what the server answers with a final
 * status and never send it again. A lock wait that ran into the statement
 * timeout used to come back as such an answer, so a confirmed dose or a day's
 * steps were lost. The rule (`isContentRefusal`, `@/lib/prisma-errors`):
 *   - what the database refuses because of the row itself is final, for that
 *     entry alone, and its neighbours land;
 *   - every other failure is answered so that each shipped app sends the
 *     batch again, and the same batch sent again, under the same
 *     Idempotency-Key, stores every entry once.
 *
 * The lock is real: another connection holds the entries' table against
 * writers past a statement timeout of one second, which stands only while the
 * table is held: under load a healthy batch can take that long. A batch gives up on the
 * first wait: with four entries each waiting its own second it would take
 * four, and with the timeout of production, minutes.
 */
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/** The statement timeout while a table is held, and at any other time. */
const TIMEOUT_MS = 1_000;
const CALM_TIMEOUT_MS = vi.hoisted(() => {
  // Read once, when `@/lib/db` builds its pool; hoisted above every import.
  process.env.DATABASE_STATEMENT_TIMEOUT_MS = "5000";
  return 5_000;
});

import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "@/generated/prisma/client";
import { getPrismaPoolMax, prisma } from "@/lib/db";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";

import { cookieJar, headerJar } from "./mock-next-headers";
import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { PHONE_BATCH_CASES, type PhoneBatchCase } from "./phone-batch-cases";
import { truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/rollups/after-measurement-mutation", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/rollups/after-measurement-mutation")
    >();
  return {
    ...actual,
    afterMeasurementMutation: vi.fn(actual.afterMeasurementMutation),
  };
});

/** The other connection: it holds the locks, and is not under the timeout. */
const other = new PrismaClient({
  adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
});

/** Set the app's statement timeout on every connection of its pool. */
async function setStatementTimeout(ms: number) {
  // Each statement keeps its connection busy, so each one gets another.
  await Promise.all(
    Array.from(
      { length: getPrismaPoolMax() },
      () =>
        prisma.$queryRaw`SELECT set_config('statement_timeout', ${String(ms)}, false), pg_sleep(0.2)::text`,
    ),
  );
}

/** Keep writers off `table` while `during` runs. */
async function whileLocked<T>(
  table: string,
  during: () => Promise<T>,
): Promise<T> {
  return other.$transaction(
    async (tx) => {
      await tx.$executeRawUnsafe(`LOCK TABLE "${table}" IN SHARE MODE`);
      await setStatementTimeout(TIMEOUT_MS);
      try {
        return await during();
      } finally {
        await setStatementTimeout(CALM_TIMEOUT_MS);
      }
    },
    { timeout: 50_000 },
  );
}

/** Make the database refuse entry 1's row with `sqlstate`. */
async function refuseEntryOne(c: PhoneBatchCase, sqlstate: string) {
  await other.$executeRawUnsafe(`
    CREATE FUNCTION test_refuse_entry() RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN
      IF ${c.isEntryOne} THEN
        RAISE EXCEPTION 'refused' USING ERRCODE = '${sqlstate}';
      END IF;
      RETURN NEW;
    END $fn$`);
  await other.$executeRawUnsafe(
    `CREATE TRIGGER test_refuse_entry BEFORE INSERT OR UPDATE ON "${c.table}"
       FOR EACH ROW EXECUTE FUNCTION test_refuse_entry()`,
  );
}

async function allowEntryOne() {
  await other.$executeRawUnsafe(
    `DROP FUNCTION IF EXISTS test_refuse_entry() CASCADE`,
  );
}

async function phone(c: PhoneBatchCase) {
  const user = await makeUser({
    timezone: "UTC",
    gender: "FEMALE",
    modulePreferencesJson: {
      nutrients: true,
      illness: true,
      cycle: true,
      mentalHealth: true,
    },
  });
  const auth = await (c.auth ?? makeSession)(user);
  const body = await c.body(user);
  /** `busy`: the send meets the failure, whose 500 no contract declares. */
  const send = (busy = false) =>
    callRoute(c.handler, {
      method: "POST",
      route: c.route,
      auth,
      headers: { "Idempotency-Key": "phone-batch-key-1" },
      body,
      ...(c.query && { query: c.query }),
      ...(busy && { contract: { skip: "the generic 500 envelope" } }),
    });
  return { user, send };
}

beforeEach(async () => {
  await allowEntryOne();
  await truncateAllTables(other);
  cookieJar.clear();
  headerJar.clear();
});
afterEach(allowEntryOne);
afterAll(() => other.$disconnect());

function expectSentAgain(
  c: PhoneBatchCase,
  answer: { status: number; data: unknown },
) {
  if (c.transient === "5xx") {
    expect(answer.status).toBeGreaterThanOrEqual(500);
    return;
  }
  expect(answer.status).toBe(200);
  const answers = c.answers(answer.data as never);
  expect(answers).toHaveLength(c.entries);
  for (const entry of answers) expect(entry).toMatchObject(c.transient);
}

describe.each(PHONE_BATCH_CASES)("$name", (c) => {
  it("is sent again after a lock timeout, and stored once", async () => {
    const { user, send } = await phone(c);
    let took = 0;
    const waited = await whileLocked(c.table, async () => {
      const started = Date.now();
      const answer = await send(true);
      took = Date.now() - started;
      return answer;
    });
    expectSentAgain(c, waited);
    expect(took).toBeGreaterThanOrEqual(TIMEOUT_MS);
    if (c.entries > 1) expect(took).toBeLessThan(3 * TIMEOUT_MS);
    expect(await c.stored(user.id)).toBe(0);

    expect((await send()).status).toBeLessThan(300);
    expect(await c.stored(user.id)).toBe(c.entries);
    // The answer was lost on the way: the app sends it once more.
    expect((await send()).status).toBeLessThan(300);
    expect(await c.stored(user.id)).toBe(c.entries);
  });

  it("is sent again after a deadlock on one entry, and stored once", async () => {
    const { user, send } = await phone(c);
    await refuseEntryOne(c, "40P01");
    const failed = await send(true);
    if (c.transient === "5xx") {
      expect(failed.status).toBeGreaterThanOrEqual(500);
    } else {
      expect(c.answers(failed.data as never)[1]).toMatchObject(c.transient);
    }
    await allowEntryOne();
    expect((await send()).status).toBeLessThan(300);
    expect(await c.stored(user.id)).toBe(c.entries);
  });

  if (c.refused) {
    it("leaves out only the entry whose row the database refuses", async () => {
      const { user, send } = await phone(c);
      await refuseEntryOne(c, "23514");
      const answer = await send();
      expect(answer.status).toBe(200);
      const answers = c.answers(answer.data as never);
      expect(answers[1]).toMatchObject(c.refused!);
      expect(await c.stored(user.id)).toBe(c.entries - 1);
      // Sent again, it is refused again, and still holds nobody back.
      expect((await send()).status).toBe(200);
      expect(await c.stored(user.id)).toBe(c.entries - 1);
    });
  }
});

describe("a Health Connect batch that fails half way", () => {
  it("recomputes the days of what had landed", async () => {
    const steps = PHONE_BATCH_CASES.find((c) => c.name.endsWith("day totals"))!;
    const { user, send } = await phone({
      ...steps,
      body: async (forUser) => ({
        ...((await steps.body(forUser)) as object),
        records: [
          {
            id: "00000009-aaaa-4bbb-8ccc-000000000009",
            type: "WeightRecord",
            time: "2026-11-02T06:00:00.000Z",
            zoneOffsetSeconds: 0,
            fields: { weight: 71_000 },
          },
        ],
      }),
    });
    await refuseEntryOne(steps, "40P01");
    vi.mocked(afterMeasurementMutation).mockClear();
    expect((await send(true)).status).toBe(500);
    // Sent again, the weight reads `unchanged`: this is its only chance.
    expect(afterMeasurementMutation).toHaveBeenCalledWith(
      user.id,
      expect.arrayContaining([expect.objectContaining({ type: "WEIGHT" })]),
      { source: "sync" },
    );
  });
});

describe("a Health Connect item no database could hold", () => {
  const id = "00000009-aaaa-4bbb-8ccc-000000000009";
  const weight = {
    id,
    type: "WeightRecord",
    time: "2026-11-09T06:00:00.000Z",
    fields: { weight: 71_000 },
  };
  const hour = { metric: "HEART_RATE_BPM", avg: 60, min: 50, max: 70 };
  it.each([
    ["a NUL in the app's name", { ...weight, package: "com.a\u0000b" }],
    ["a NUL in the device", { ...weight, device: { model: "X\u0000" } }],
    ["half a surrogate pair", { ...weight, package: "com.a\uD800b" }],
    ["a reading in the year 1", { ...weight, time: "0001-01-01T00:00:00Z" }],
    ["a reading in the year 9999", { ...weight, time: "9999-12-31T23:00:00Z" }],
    [
      "a day that is not on the calendar",
      { metric: "STEPS_COUNT_TOTAL", day: "2026-02-30", value: 10 },
    ],
    [
      "an hour that is not on the clock",
      { ...hour, hour: "2026-11-09T31", zoneOffsetSeconds: 0 },
    ],
  ])("is refused by itself: %s", async (_name, item) => {
    const readings = PHONE_BATCH_CASES.find((c) =>
      c.name.endsWith("readings"),
    )!;
    const kind = "metric" in item ? "aggregate" : "record";
    const { user, send } = await phone({
      ...readings,
      body: async (forUser) => {
        const body = (await readings.body(forUser)) as { records: unknown[] };
        return kind === "record"
          ? { ...body, records: [...body.records, item] }
          : { ...body, aggregates: [item] };
      },
    });
    const answer = await send();
    expect(answer.status).toBe(200);
    expect((answer.data as { results: unknown[] }).results).toContainEqual({
      kind,
      index: kind === "record" ? 4 : 0,
      status: "rejected",
      reason: "malformed",
    });
    expect(await readings.stored(user.id)).toBe(4);
  });
});

describe("a Health Connect page split over a refused reading", () => {
  it("still leaves out what the person excluded, deleted or could not weigh", async () => {
    const readings = PHONE_BATCH_CASES.find((c) =>
      c.name.endsWith("readings"),
    )!;
    const extra = (n: number, grams: number) => ({
      id: `0000001${n}-aaaa-4bbb-8ccc-00000000001${n}`,
      type: "WeightRecord",
      time: `2026-12-0${n}T06:00:00.000Z`,
      zoneOffsetSeconds: 0,
      fields: { weight: grams },
    });
    const [deleted, excluded, tooHeavy] = [
      extra(1, 80_000),
      extra(2, 81_000),
      extra(3, 900_000),
    ];
    let records: unknown[] = [deleted];
    const { user } = await phone(readings);
    const auth = await readings.auth!(user);
    const send = async (key: string) => {
      const answer = await callRoute(readings.handler, {
        method: "POST",
        route: readings.route,
        auth,
        headers: { "Idempotency-Key": key },
        body: { phase: "live", records, aggregates: [], deletes: [] },
      });
      expect(answer.status).toBe(200);
      return (answer.data as { results: Array<Record<string, unknown>> })
        .results;
    };
    await send("split-page-key-1");
    await other.measurement.updateMany({
      where: { userId: user.id },
      data: { deletedAt: new Date() },
    });
    await other.syncExclusion.create({
      data: {
        userId: user.id,
        source: "HEALTH_CONNECT",
        type: "WEIGHT",
        fromAt: new Date("2026-12-02T00:00:00.000Z"),
        toAt: new Date("2026-12-03T00:00:00.000Z"),
      },
    });
    const page = (await readings.body(user)) as { records: unknown[] };
    records = [deleted, ...page.records, excluded, tooHeavy];
    await refuseEntryOne(readings, "23514");

    const answers = await send("split-page-key-2");
    expect(answers.map((r) => r.reason ?? r.status)).toEqual([
      "deleted_in_healthlog",
      "inserted",
      "unwritable",
      "inserted",
      "inserted",
      "excluded",
      "out_of_range",
    ]);
    const live = await other.measurement.count({
      where: { userId: user.id, deletedAt: null },
    });
    expect(live).toBe(3);
  });
});

describe("a mood logged on an instant another one holds", () => {
  const mood = PHONE_BATCH_CASES.find((c) => c.table === "mood_entries")!;
  const at = "2026-11-02T06:00:00.000Z";
  async function sender() {
    const { user } = await phone(mood);
    const auth = await makeSession(user);
    const send = async (externalId: string, label: string, key: string) => {
      const answer = await callRoute(mood.handler, {
        method: "POST",
        route: mood.route,
        auth,
        headers: { "Idempotency-Key": key },
        body: { entries: [{ mood: label, moodLoggedAt: at, externalId }] },
      });
      expect(answer.status).toBe(200);
      return (answer.data as { entries: Array<Record<string, unknown>> })
        .entries[0]!;
    };
    const rows = () =>
      other.moodEntry.findMany({
        where: { userId: user.id },
        orderBy: { moodLoggedAt: "asc" },
        select: { id: true, mood: true, externalId: true },
      });
    return { send, rows };
  }
  const [first, second] = [
    "00000001-AAAA-4BBB-8CCC-000000000001",
    "00000002-AAAA-4BBB-8CCC-000000000002",
  ];

  it("is stored beside it, once however often it is sent", async () => {
    const { send, rows } = await sender();
    await send(first, "GUT", "mood-key-0001");
    const answer = await send(second, "SCHLECHT", "mood-key-0002");
    expect(answer).toMatchObject({ status: "inserted" });
    const again = await send(second, "SCHLECHT", "mood-key-0003");
    expect(again).toMatchObject({ status: "duplicate", id: answer.id });
    expect(await rows()).toMatchObject([
      { mood: "GUT", externalId: first },
      { mood: "SCHLECHT", externalId: second, id: answer.id },
    ]);
  });

  it("is the same entry when it is the same mood, and names its row", async () => {
    const { send, rows } = await sender();
    const { id } = await send(first, "GUT", "mood-key-0001");
    const answer = await send(second, "GUT", "mood-key-0002");
    expect(answer).toMatchObject({ status: "duplicate", id });
    expect(await rows()).toHaveLength(1);
  });

  it("stays deleted when the person deleted that same mood", async () => {
    const { send, rows } = await sender();
    const { id } = await send(first, "GUT", "mood-key-0001");
    await other.moodEntry.update({
      where: { id: id as string },
      data: { deletedAt: new Date() },
    });
    const answer = await send(second, "GUT", "mood-key-0002");
    expect(answer).toMatchObject({
      status: "skipped",
      reason: "deleted_in_healthlog",
      id,
    });
    expect(await rows()).toHaveLength(1);
  });
});

describe("moods that meet on one instant", () => {
  const mood = PHONE_BATCH_CASES.find((c) => c.table === "mood_entries")!;
  const at = (ms: number) => new Date(Date.UTC(2026, 10, 2, 6, 0, 0, ms));
  const ids = [1, 2, 3].map(
    (n) => `0000000${n}-AAAA-4BBB-8CCC-00000000000${n}`,
  );
  let keys = 0;
  async function sender() {
    const { user } = await phone(mood);
    const auth = await makeSession(user);
    const send = (label: string, externalId?: string, ms = 0) =>
      callRoute(mood.handler, {
        method: "POST",
        route: mood.route,
        auth,
        headers: { "Idempotency-Key": `mood-meet-key-${(keys += 1)}` },
        body: {
          entries: [
            { mood: label, moodLoggedAt: at(ms).toISOString(), externalId },
          ],
        },
        contract: { skip: "asserts the status itself" },
      }).then((answer) => ({
        http: answer.status,
        ...(
          answer.data as {
            entries: Array<{ id?: string; status?: string }>;
          } | null
        )?.entries[0],
      }));
    const rows = () =>
      other.moodEntry.findMany({
        where: { userId: user.id },
        orderBy: { moodLoggedAt: "asc" },
        select: { id: true, mood: true, moodLoggedAt: true },
      });
    return { send, rows };
  }

  it("passes over an instant held by an entry without an id", async () => {
    const { send, rows } = await sender();
    expect(await send("GUT", ids[0])).toMatchObject({ http: 200 });
    expect(await send("OKAY", undefined, 1)).toMatchObject({ http: 200 });
    expect(await send("SCHLECHT", ids[1])).toMatchObject({
      http: 200,
      status: "inserted",
    });
    expect(await rows()).toMatchObject([
      { mood: "GUT", moodLoggedAt: at(0) },
      { mood: "OKAY", moodLoggedAt: at(1) },
      { mood: "SCHLECHT", moodLoggedAt: at(2) },
    ]);
  });

  /** Every insert waits, so sends made together all pass the pre-read. */
  async function together<T>(sends: () => Array<Promise<T>>): Promise<T[]> {
    await other.$executeRawUnsafe(`
      CREATE FUNCTION test_refuse_entry() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN PERFORM pg_sleep(0.3); RETURN NEW; END $fn$`);
    await other.$executeRawUnsafe(
      `CREATE TRIGGER test_refuse_entry BEFORE INSERT ON "mood_entries"
         FOR EACH ROW EXECUTE FUNCTION test_refuse_entry()`,
    );
    return Promise.all(sends());
  }

  it("answers both sends of one entry with its one row", async () => {
    const { send, rows } = await sender();
    const both = await together(() => [
      send("GUT", ids[0]),
      send("GUT", ids[0]),
    ]);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    for (const answer of both) {
      expect(answer).toMatchObject({ http: 200, id: stored[0]!.id });
    }
  });

  it("answers the loser of one mood under two ids with the winner's row", async () => {
    const { send, rows } = await sender();
    const both = await together(() => [
      send("GUT", ids[0]),
      send("GUT", ids[1]),
    ]);
    const stored = await rows();
    expect(stored).toHaveLength(1);
    expect(both.map((a) => a.status).sort()).toEqual(["duplicate", "inserted"]);
    for (const answer of both) {
      expect(answer).toMatchObject({ http: 200, id: stored[0]!.id });
    }
  });

  it("stores two moods that go for the same free instant at once", async () => {
    const { send, rows } = await sender();
    await send("GUT", ids[0]);
    const both = await together(() => [
      send("SCHLECHT", ids[1]),
      send("OKAY", ids[2]),
    ]);
    for (const answer of both) {
      expect(answer).toMatchObject({ http: 200, status: "inserted" });
    }
    expect((await rows()).map((r) => r.moodLoggedAt)).toEqual(
      [0, 1, 2].map(at),
    );
  });
});

describe("a dose without a key of its own", () => {
  it("is stored once when its batch is sent again", async () => {
    const intakes = PHONE_BATCH_CASES.find((c) => c.table.includes("intake"))!;
    const { user, send } = await phone({
      ...intakes,
      body: async (forUser) => {
        const { entries } = (await intakes.body(forUser)) as {
          entries: Array<Record<string, unknown>>;
        };
        return {
          entries: entries.map(({ idempotencyKey: _key, ...entry }) => entry),
        };
      },
    });
    const second = "NEW.taken_at = '2026-11-02 07:00:00'";
    await refuseEntryOne({ ...intakes, isEntryOne: second }, "40P01");
    expect((await send(true)).status).toBe(500);
    expect(await intakes.stored(user.id)).toBe(1);
    await allowEntryOne();
    expect((await send()).status).toBe(200);
    expect(await intakes.stored(user.id)).toBe(4);
  });
});
