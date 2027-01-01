/**
 * `POST /api/ingest/openscale` against a real Postgres: what openScale-sync's
 * webhook posts, with synthetic weigh-ins in the shape its source writes
 * (`WebhookSync.kt`, 0.6.5). Held here:
 *
 *   - only a readings token gets in, and one address takes one openScale user;
 *   - a retry, a full re-send and an update never store a weigh-in twice;
 *   - the same weigh-in from the CSV export or from Health Connect is one,
 *     whichever came first;
 *   - what the person corrected or deleted in HealthLog stays that way;
 *   - delete and update touch only what this webhook wrote, clear nothing;
 *     a weigh-in older than a day is never deleted from openScale.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DELETE as deleteReading,
  PUT as editReading,
} from "@/app/api/measurements/[id]/route";
import { POST } from "@/app/api/ingest/openscale/route";
import type { MeasurementType } from "@/generated/prisma/client";
import { textToStream } from "@/lib/import/csv-stream";
import { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { importOpenscaleCsv } from "@/lib/import/openscale-csv";
import { withJobLock } from "@/lib/jobs/job-lock";
import { buildHealthConnectOrigin } from "@/lib/measurements/reading-origin";
import { openscaleCsvQuerySchema } from "@/lib/validations/record-import";

import { callRoute } from "../kit/call-route";
import {
  makeMeasurement,
  makeSession,
  makeToken,
  makeUser,
  type BearerFixture,
} from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
const AT = "2025-03-01T06:12:34.000Z";
/** Two hours ago, on the second: a deletion of it is followed. */
const FRESH = new Date(
  Math.floor(Date.now() / 1000) * 1000 - 7_200_000,
).toISOString();
const SCOPE = "measurements:write";

let user: Awaited<ReturnType<typeof makeUser>>;
let token: BearerFixture;

beforeEach(async () => {
  await truncateAllTables(prisma);
  user = await makeUser({ timezone: TZ });
  token = await makeToken(user, { permissions: [SCOPE] });
});
const weighIn = (over: Record<string, unknown> = {}) => ({
  id: 1,
  userId: 1,
  username: "Test",
  date: AT,
  weight: 80,
  body_fat: 22.4,
  water: 55.2,
  values: [
    { key: "weight", name: "Weight", unit: "kg", isDerived: false, value: 80 },
    { key: "bone", name: "Bone", unit: "kg", isDerived: false, value: 3.1 },
  ],
  ...over,
});

type Answer = Record<string, number> & {
  skippedByReason: Record<string, number>;
};

/** What the audit log counted for each message, oldest first. */
async function counted(userId = user.id): Promise<Answer[]> {
  const rows = await prisma.auditLog.findMany({
    where: { userId, action: "ingest.openscale" },
    orderBy: { createdAt: "asc" },
    select: { details: true },
  });
  return rows.map((row) => JSON.parse(row.details!) as Answer);
}

async function post(
  body: unknown,
  opts: { user?: number | null; auth?: BearerFixture } = {},
) {
  const res = await callRoute(POST, {
    method: "POST",
    route: "/api/ingest/openscale",
    auth: opts.auth ?? token,
    query: opts.user === null ? {} : { user: opts.user ?? 1 },
    body,
  });
  return {
    ...res,
    data: res.data as Answer,
    counts: (await counted()).at(-1)!,
  };
}

const live = (type?: MeasurementType) =>
  prisma.measurement.findMany({
    where: { userId: user.id, deletedAt: null, ...(type ? { type } : {}) },
    orderBy: { type: "asc" },
  });

async function csv(text: string) {
  return importOpenscaleCsv({
    userId: user.id,
    tz: TZ,
    stream: textToStream(text, 64),
    maxBytes: 1_000_000,
    query: openscaleCsvQuerySchema.parse({ dryRun: "0" }),
  });
}
const CSV = "DATE,TIME,WEIGHT,BODY_FAT,WATER,BONE\n";
/** The weigh-in as the export writes it, in the phone's local time. */
const csvRow = (at: string) =>
  `${new Date(at).toLocaleString("sv-SE", { timeZone: TZ }).replace(" ", ",")},80.0,22.4,55.2,3.1\n`;
const CSV_ROW = csvRow(AT);

/** The weigh-in as openScale-sync writes it into Health Connect. */
async function healthConnect(value = 80) {
  const sink = new HealthConnectSink(prisma, user.id, "sync");
  return sink.writeRows(
    [
      {
        type: "WEIGHT",
        value,
        measuredAt: new Date(AT),
        externalId: "hc:weigh-in-1",
        sleepStage: null,
        deviceType: null,
        origin: buildHealthConnectOrigin({
          package: "com.health.openscale.sync",
        }),
      },
    ],
    { sameReadingCheck: true, hourlyPulse: false },
  );
}

describe("getting in", () => {
  it("takes a readings token only", async () => {
    const wildcard = await makeToken(user);
    expect((await post({ event: "test" }, { auth: wildcard })).status).toBe(
      403,
    );
    const other = await makeToken(user, { permissions: ["workouts:write"] });
    expect((await post({ event: "test" }, { auth: other })).status).toBe(403);
    expect((await post({ event: "test" })).status).toBe(200);
    expect(await live()).toHaveLength(0);
  });

  it("asks for the openScale user and names the ones it was sent", async () => {
    const res = await post(
      {
        event: "insert",
        measurements: [weighIn(), weighIn({ userId: 2, username: "Other" })],
      },
      { user: null },
    );
    expect(res.status).toBe(422);
    expect(res.error).toContain("?user=");
    expect(res.error).toContain("1 (Test), 2 (Other)");
    // openScale-sync shows the first 200 characters of the answer.
    expect(res.error!.length).toBeLessThan(170);
    expect(await live()).toHaveLength(0);
  });

  it("stores one openScale user and leaves the family's out", async () => {
    const res = await post({
      event: "insert",
      measurements: [
        weighIn(),
        weighIn({ userId: 2, weight: 60, date: "2025-03-01T06:20:00.000Z" }),
      ],
    });
    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ weighIns: 1, otherUsers: 1, received: 4 });
    expect((await live("WEIGHT")).map((r) => r.value)).toEqual([80]);
    // Later, one at a time.
    const alone = await post({ event: "insert", ...weighIn({ userId: 2 }) });
    expect(alone.status).toBe(200);
    expect(alone.data).toMatchObject({ weighIns: 0, otherUsers: 1 });
  });

  it("says so when the number in the address fits nobody", async () => {
    const res = await post({ event: "insert", ...weighIn() }, { user: 9 });
    expect(res.status).toBe(422);
    expect(res.error).toContain("1 (Test)");
  });

  it("never lets a second openScale user onto the same token", async () => {
    await post({ event: "insert", ...weighIn() });
    const res = await post(
      { event: "insert", ...weighIn({ userId: 2, weight: 60 }) },
      { user: 2 },
    );
    expect(res.status).toBe(409);
    expect((await live("WEIGHT")).map((r) => r.value)).toEqual([80]);
    // The person's second account has a token of its own.
    const second = await makeUser({ timezone: TZ });
    const own = await makeToken(second, { permissions: [SCOPE] });
    expect(
      (
        await post(
          { event: "insert", ...weighIn({ userId: 2, weight: 60 }) },
          { user: 2, auth: own },
        )
      ).status,
    ).toBe(200);
    expect(await live("WEIGHT")).toHaveLength(1);
  });

  it("refuses what is no openScale message", async () => {
    expect((await post({ hello: 1 })).status).toBe(422);
    expect((await post({ event: "insert", measurements: [{}] })).status).toBe(
      422,
    );
  });
});

describe("the same weigh-in again", () => {
  it("counts once inside one message, the first as sent", async () => {
    const res = await post({
      event: "insert",
      measurements: [weighIn(), weighIn({ weight: 90 })],
    });
    expect(res.counts).toMatchObject({ inserted: 4, updated: 0 });
    expect((await live("WEIGHT")).map((r) => r.value)).toEqual([80]);
  });

  it("is stored once, however often it is sent", async () => {
    expect(
      (await post({ event: "insert", ...weighIn() })).counts.inserted,
    ).toBe(4);
    const before = await live();
    for (const event of ["insert", "update"]) {
      const res = await post({ event, measurements: [weighIn()] });
      expect(res.counts).toMatchObject({
        inserted: 0,
        updated: 0,
        unchanged: 4,
      });
    }
    expect(await live()).toEqual(before);
    expect(before.every((r) => r.source === "EXTERNAL")).toBe(true);
    expect(before.every((r) => r.ingestTokenId === token.tokenId)).toBe(true);
  });

  it("follows a correction and a value removed in openScale", async () => {
    await post({ event: "insert", ...weighIn() });
    const res = await post({
      event: "update",
      ...weighIn({
        weight: 81,
        body_fat: undefined,
        values: [
          { key: "weight", unit: "kg", value: 81 },
          { key: "bone", unit: "kg", value: 3.1 },
        ],
      }),
    });
    expect(res.counts).toMatchObject({ deleted: 1 });
    const rows = await live();
    expect(rows.map((r) => [r.type, r.value])).toEqual(
      expect.arrayContaining([
        ["WEIGHT", 81],
        ["TOTAL_BODY_WATER", 44.71],
        ["BONE_MASS", 3.1],
      ]),
    );
    expect(rows).toHaveLength(3);
  });

  it("is one weigh-in after a move to another time zone", async () => {
    await post({ event: "insert", ...weighIn() });
    await prisma.user.update({
      where: { id: user.id },
      data: { timezone: "America/New_York" },
    });
    await post({ event: "update", measurements: [weighIn()] });
    expect(await live()).toHaveLength(4);
  });
});

describe("the same weigh-in another way", () => {
  it("CSV first, webhook second", async () => {
    await csv(CSV + CSV_ROW);
    const before = await live();
    const res = await post({ event: "insert", ...weighIn() });
    expect(res.counts).toMatchObject({ inserted: 0, duplicates: 4 });
    expect(await live()).toEqual(before);
  });

  it("webhook first, CSV second, also after a correction", async () => {
    await post({ event: "insert", ...weighIn() });
    await edit("WEIGHT", { value: 79 });
    const result = await csv(CSV + CSV_ROW);
    expect(result).toMatchObject({ inserted: 0, duplicates: 1 });
    expect((await live("WEIGHT")).map((r) => r.value)).toEqual([79]);
    expect(await live()).toHaveLength(4);
  });

  it("Health Connect first, webhook second", async () => {
    await healthConnect();
    expect(await live("WEIGHT")).toHaveLength(1);
    const res = await post({ event: "insert", ...weighIn() });
    expect(res.counts).toMatchObject({ inserted: 3, duplicates: 1 });
    expect((await live("WEIGHT")).map((r) => r.source)).toEqual([
      "HEALTH_CONNECT",
    ]);
  });

  it("webhook first, Health Connect second", async () => {
    await post({ event: "insert", ...weighIn() });
    await healthConnect();
    expect((await live("WEIGHT")).map((r) => r.source)).toEqual(["EXTERNAL"]);
  });

  it("typed in by hand within the minute", async () => {
    await makeMeasurement(user, {
      value: 80,
      measuredAt: new Date("2025-03-01T06:12:00Z"),
    });
    const res = await post({ event: "insert", ...weighIn() });
    expect(res.counts).toMatchObject({ inserted: 3, duplicates: 1 });
  });
});

async function edit(type: MeasurementType, body: object) {
  const [row] = await live(type);
  const res = await callRoute(editReading, {
    method: "PUT",
    route: "/api/measurements/{id}",
    params: { id: row!.id },
    auth: await makeSession(user),
    body,
  });
  expect(res.status).toBe(200);
}

describe("what the person did in HealthLog stays", () => {
  it("a corrected value outlives update, re-send and delete", async () => {
    await post({ event: "insert", ...weighIn({ date: FRESH }) });
    await edit("WEIGHT", { value: 79 });
    const res = await post({
      event: "update",
      ...weighIn({ weight: 82, date: FRESH }),
    });
    expect(res.counts.kept).toBe(1);
    await post({ event: "delete", userId: 1, date: FRESH });
    expect((await live()).map((r) => [r.type, r.value])).toEqual([
      ["WEIGHT", 79],
    ]);
  });

  it("a corrected time does not bring the old one back", async () => {
    await post({ event: "insert", ...weighIn() });
    await edit("WEIGHT", { measuredAt: "2025-03-01T08:00:00.000Z" });
    await post({ event: "update", measurements: [weighIn()] });
    expect(await live("WEIGHT")).toHaveLength(1);
  });

  it("a note alone does not freeze the value", async () => {
    await post({ event: "insert", ...weighIn() });
    await edit("WEIGHT", { notes: "after breakfast" });
    await post({ event: "update", ...weighIn({ weight: 82 }) });
    const [row] = await live("WEIGHT");
    expect(row!.value).toBe(82);
    expect(row!.notesEncrypted).not.toBeNull();
  });

  it("a deleted reading stays deleted, also one from Health Connect", async () => {
    const remove = async () => {
      const [row] = await live("WEIGHT");
      const res = await callRoute(deleteReading, {
        method: "DELETE",
        route: "/api/measurements/{id}",
        params: { id: row!.id },
        auth: await makeSession(user),
      });
      expect(res.status).toBe(200);
    };
    await post({ event: "insert", ...weighIn() });
    await remove();
    await post({ event: "update", measurements: [weighIn()] });
    expect(await live("WEIGHT")).toHaveLength(0);

    await prisma.measurement.deleteMany({ where: { userId: user.id } });
    await healthConnect();
    await remove();
    await post({ event: "insert", ...weighIn() });
    expect(await live("WEIGHT")).toHaveLength(0);
  });
});

describe("a token that may only write", () => {
  it.each([
    ["a reading typed in", false],
    ["a reading of a metric it does not sync", true],
  ])("learns nothing about %s", async (_name, excluded) => {
    // One record holds 80 kg at that minute, the other holds nothing.
    const empty = await makeUser({ timezone: TZ });
    const answersOf = async (owner: typeof user, auth: BearerFixture) => {
      if (excluded) {
        await prisma.syncExclusion.create({
          data: { userId: owner.id, source: "EXTERNAL", type: "WEIGHT" },
        });
      }
      const guess = { id: 1, userId: 1, date: FRESH, weight: 80 };
      const answers = [];
      for (const body of [
        { event: "insert", ...guess },
        { event: "insert", ...guess },
        { event: "update", ...guess },
        { event: "delete", userId: 1, date: FRESH },
        { event: "insert", ...guess },
      ]) {
        const { status, data } = await post(body, { auth });
        answers.push({ status, data });
      }
      return answers;
    };
    await makeMeasurement(user, { value: 80, measuredAt: new Date(FRESH) });

    expect(await answersOf(user, token)).toEqual(
      await answersOf(empty, await makeToken(empty, { permissions: [SCOPE] })),
    );
    // The log of the person whose record it is still tells them apart.
    expect((await counted())[0]!.duplicates).toBe(1);
    expect((await counted(empty.id))[0]!.duplicates).toBe(0);
  });
});

describe("delete and clear", () => {
  it("delete takes back this weigh-in only, and a re-send restores it", async () => {
    await makeMeasurement(user, { value: 75, measuredAt: new Date(FRESH) });
    await post({ event: "insert", ...weighIn({ date: FRESH }) });
    await post({
      event: "insert",
      ...weighIn({ date: "2025-03-02T06:00:00.000Z" }),
    });
    const res = await post({ event: "delete", userId: 1, date: FRESH });
    expect(res.counts.deleted).toBe(4);
    const left = await live("WEIGHT");
    expect(left.map((r) => r.source).sort()).toEqual(["EXTERNAL", "MANUAL"]);
    // Twice is nothing more.
    expect(
      (await post({ event: "delete", userId: 1, date: FRESH })).counts.deleted,
    ).toBe(0);
    await post({ event: "insert", ...weighIn({ date: FRESH }) });
    expect(await live("WEIGHT")).toHaveLength(3);
  });

  it("delete leaves CSV rows, another token's rows and other users alone", async () => {
    await csv(CSV + csvRow(FRESH));
    await makeMeasurement(user, {
      source: "EXTERNAL",
      externalId: "bridge-1",
      measuredAt: new Date(FRESH),
      ingestTokenId: token.tokenId,
    });
    await post({ event: "delete", userId: 1, date: FRESH });
    expect(await live()).toHaveLength(5);

    await prisma.measurement.deleteMany({ where: { userId: user.id } });
    await post({ event: "insert", ...weighIn({ date: FRESH }) });
    const other = await makeToken(user, { permissions: [SCOPE] });
    await post({ event: "delete", userId: 1, date: FRESH }, { auth: other });
    await post({ event: "delete", userId: 2, date: FRESH });
    expect(await live()).toHaveLength(4);
  });

  it("clear deletes nothing and says so", async () => {
    await post({ event: "insert", ...weighIn() });
    const res = await post({ event: "clear", userId: 1 });
    expect(res.status).toBe(200);
    expect(res.counts.deleted).toBe(0);
    expect(await live()).toHaveLength(4);
  });
});

const DAY = 86_400_000;
const START = new Date("2011-01-01T06:00:00Z").getTime();
const dateOf = (i: number) => new Date(START + i * DAY).toISOString();
/** One weigh-in a day, each with a weight of its own. */
const history = (length: number) =>
  Array.from({ length }, (_, i) =>
    weighIn({ id: i, date: dateOf(i), weight: 70 + (i % 100) / 10 }),
  );
const drop = (date: string) => post({ event: "delete", userId: 1, date });

describe("a deletion from openScale is followed for a day", () => {
  const ago = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();

  it("by the weigh-in's own time", async () => {
    const [fresh, old] = [ago(23), ago(25)];
    await post({
      event: "insert",
      measurements: [weighIn({ date: fresh }), weighIn({ date: old })],
    });
    expect((await drop(fresh)).counts).toMatchObject({ deleted: 4, kept: 0 });
    expect((await drop(old)).counts).toMatchObject({ deleted: 0, kept: 1 });
    expect(
      (await live("WEIGHT")).map((r) => r.measuredAt.toISOString()),
    ).toEqual([old]);
  });

  it("so a failed clear, sent as single deletions, keeps the history", async () => {
    const measurements = [...history(40), weighIn({ id: 99, date: FRESH })];
    await post({ event: "insert", measurements });
    const rows = (where: object) =>
      prisma.measurement.findMany({
        where: { userId: user.id, ...where },
        orderBy: { id: "asc" },
      });
    const before = await rows({ measuredAt: { not: new Date(FRESH) } });
    expect(before).toHaveLength(160);
    for (const { date } of measurements) {
      expect((await drop(date as string)).status).toBe(200);
    }
    expect(await rows({ deletedAt: null })).toEqual(before);
  });

  it("and a changed time moves a fresh weigh-in", async () => {
    await post({ event: "insert", ...weighIn({ date: FRESH }) });
    const later = new Date(Date.parse(FRESH) + 600_000).toISOString();
    await drop(FRESH);
    await post({ event: "insert", ...weighIn({ date: later }) });
    expect(
      (await live("WEIGHT")).map((r) => r.measuredAt.toISOString()),
    ).toEqual([later]);
  });

  it("while an older weigh-in stays beside its new time", async () => {
    const [from, to] = [ago(48), ago(47)];
    await post({ event: "insert", ...weighIn({ date: from }) });
    await drop(from);
    await post({ event: "insert", ...weighIn({ date: to }) });
    expect(
      (await live("WEIGHT")).map((r) => r.measuredAt.toISOString()).sort(),
    ).toEqual([from, to]);
  });
});

describe("the day's figures follow", () => {
  const dayMean = async (type: MeasurementType) =>
    (
      await prisma.measurementRollup.findMany({
        where: { userId: user.id, type, granularity: "DAY" },
      })
    ).map((r) => r.mean);
  const without = (weight: number) =>
    weighIn({
      date: FRESH,
      weight,
      body_fat: undefined,
      values: [{ key: "weight", unit: "kg", value: weight }],
    });

  it("a weigh-in, its correction and its deletion", async () => {
    await post({ event: "insert", ...weighIn({ date: FRESH }) });
    expect(await dayMean("WEIGHT")).toEqual([80]);
    await post({ event: "update", ...without(81) });
    expect(await dayMean("WEIGHT")).toEqual([81]);
    expect(await dayMean("BODY_FAT")).toEqual([]);
    await drop(FRESH);
    expect(await dayMean("WEIGHT")).toEqual([]);
  });

  it("also when removing a value runs into a lock after the rest landed", async () => {
    await post({ event: "insert", ...weighIn({ date: FRESH }) });
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION test_busy_removal() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF NEW.deleted_at IS NOT NULL THEN
          RAISE EXCEPTION 'busy' USING ERRCODE = '40P01';
        END IF;
        RETURN NEW;
      END $fn$`);
    try {
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER test_busy_removal BEFORE UPDATE ON measurements
           FOR EACH ROW EXECUTE FUNCTION test_busy_removal()`,
      );
      const failed = await callRoute(POST, {
        method: "POST",
        route: "/api/ingest/openscale",
        auth: token,
        query: { user: 1 },
        body: { event: "update", ...without(81) },
        contract: { skip: "the generic 500 envelope" },
      });
      expect(failed.status).toBe(500);
      expect(await dayMean("WEIGHT")).toEqual([81]);
    } finally {
      await prisma.$executeRawUnsafe(
        "DROP FUNCTION IF EXISTS test_busy_removal() CASCADE",
      );
    }
    // The app sends it again.
    const again = await post({ event: "update", ...without(81) });
    expect(again.counts).toMatchObject({ deleted: 2 });
    expect(await dayMean("BODY_FAT")).toEqual([]);
  });
});

describe("a token whose weigh-ins were all here before", () => {
  it("knows its openScale user all the same", async () => {
    await csv(CSV + CSV_ROW);
    const other = weighIn({ userId: 2, weight: 60 });
    const first = await post({
      event: "update",
      measurements: [weighIn(), other],
    });
    expect(first.counts).toMatchObject({ inserted: 0, duplicates: 4 });
    const alone = await post({ event: "insert", ...other });
    expect(alone.status).toBe(200);
    expect(alone.data).toMatchObject({ weighIns: 0, otherUsers: 1 });
    expect(
      (await post({ event: "insert", ...other }, { user: 2 })).status,
    ).toBe(409);
    expect((await live("WEIGHT")).map((r) => r.value)).toEqual([80]);
  });
});

describe("a full sync the app gave up on", () => {
  const seconds = async <T>(label: string, run: () => Promise<T>) => {
    const from = performance.now();
    const result = await run();
    const took = (performance.now() - from) / 1000;
    process.stdout.write(
      `5,000 openScale weigh-ins, ${label}: ${took.toFixed(1)} s\n`,
    );
    return { result, took };
  };
  /** Every value once, each signed by the token. */
  const expectOnce = async (count: number) => {
    const rows = await live();
    expect(rows).toHaveLength(count);
    expect(
      new Set(rows.map((r) => `${r.type} ${r.measuredAt.getTime()}`)).size,
    ).toBe(count);
    expect(rows.every((r) => r.ingestTokenId === token.tokenId)).toBe(true);
  };

  it("5,000 weigh-ins and their repeat stay far below its 30 s", async () => {
    const measurements = history(5000);
    const send = () => post({ event: "insert", measurements });
    const first = await seconds("first", send);
    expect(first.result.counts).toMatchObject({ inserted: 20_000 });
    const again = await seconds("repeat", send);
    expect(again.result.counts).toMatchObject({
      inserted: 0,
      unchanged: 20_000,
    });
    await expectOnce(20_000);
    // openScale-sync waits 30 s for the answer (`WebhookService.kt`).
    // Measured 4 s on a free machine and 13 s on a crowded one.
    expect(first.took).toBeLessThan(20);
    expect(again.took).toBeLessThan(20);
  }, 300_000);

  it("a repeat sent meanwhile waits its turn and stores nothing twice", async () => {
    const measurements = history(1000);
    const send = () => post({ event: "insert", measurements });
    const answers = await Promise.all([send(), send()]);
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(
      (await counted()).map((c) => c.inserted).sort((a, b) => a - b),
    ).toEqual([0, 4000]);
    await expectOnce(4000);
  }, 120_000);

  it("a repeat is sent back while the first one is still storing", async () => {
    const measurements = history(40);
    const send = () => post({ event: "insert", measurements });
    const turn = await withJobLock(
      `openscale-sync:${token.tokenId}`,
      async () => {
        const waiting = await send();
        // A single weigh-in goes through beside it.
        const single = await post({ event: "insert", ...weighIn() });
        return { waiting, single };
      },
    );
    if (!turn.ran) throw new Error("the lock was not free");
    expect(turn.result.waiting.status).toBe(503);
    expect(turn.result.single.status).toBe(200);
    expect(await live("WEIGHT")).toHaveLength(1);
    expect((await send()).status).toBe(200);
  });

  it("one that failed half way is completed by the next", async () => {
    const measurements = history(300);
    const send = () => post({ event: "insert", measurements });
    await prisma.$executeRawUnsafe(`
      CREATE FUNCTION test_half_way() RETURNS trigger LANGUAGE plpgsql AS $fn$
      BEGIN
        IF NEW.measured_at = '${dateOf(150)}' THEN
          RAISE EXCEPTION 'busy' USING ERRCODE = '40P01';
        END IF;
        RETURN NEW;
      END $fn$`);
    try {
      await prisma.$executeRawUnsafe(
        `CREATE TRIGGER test_half_way BEFORE INSERT ON measurements
           FOR EACH ROW EXECUTE FUNCTION test_half_way()`,
      );
      expect((await send()).status).toBe(503);
    } finally {
      await prisma.$executeRawUnsafe(
        "DROP FUNCTION IF EXISTS test_half_way() CASCADE",
      );
    }
    const stored = (await live()).length;
    expect(stored).toBeGreaterThan(0);
    expect(stored).toBeLessThan(1200);
    expect((await send()).counts).toMatchObject({
      inserted: 1200 - stored,
      unchanged: stored,
    });
    await expectOnce(1200);
  });
});

it("reads a whole history in one post", async () => {
  const measurements = history(400);
  const res = await post({ event: "insert", measurements });
  expect(res.data).toMatchObject({ weighIns: 400, received: 1600 });
  const again = await post({ event: "update", measurements });
  expect(again.counts).toMatchObject({ inserted: 0, unchanged: 1600 });
});
