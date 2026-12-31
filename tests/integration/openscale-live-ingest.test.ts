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
 *   - delete and update touch only what this webhook wrote, clear nothing.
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
  return { ...res, data: res.data as Answer };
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
const CSV_ROW = "2025-03-01,07:12:34,80.0,22.4,55.2,3.1\n";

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
        origin: "com.health.openscale.sync",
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
    expect(res.data).toMatchObject({ weighIns: 1, otherUsers: 1, inserted: 4 });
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
    expect(res.data).toMatchObject({ inserted: 4, updated: 0 });
    expect((await live("WEIGHT")).map((r) => r.value)).toEqual([80]);
  });

  it("is stored once, however often it is sent", async () => {
    expect((await post({ event: "insert", ...weighIn() })).data.inserted).toBe(
      4,
    );
    const before = await live();
    for (const event of ["insert", "update"]) {
      const res = await post({ event, measurements: [weighIn()] });
      expect(res.data).toMatchObject({ inserted: 0, updated: 0, unchanged: 4 });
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
    expect(res.data).toMatchObject({ deleted: 1 });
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
    expect(res.data).toMatchObject({ inserted: 0, duplicates: 4 });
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
    expect(res.data).toMatchObject({ inserted: 3, duplicates: 1 });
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
    expect(res.data).toMatchObject({ inserted: 3, duplicates: 1 });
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
    await post({ event: "insert", ...weighIn() });
    await edit("WEIGHT", { value: 79 });
    const res = await post({ event: "update", ...weighIn({ weight: 82 }) });
    expect(res.data.kept).toBe(1);
    await post({ event: "delete", userId: 1, date: AT });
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

describe("delete and clear", () => {
  it("delete takes back this weigh-in only, and a re-send restores it", async () => {
    await makeMeasurement(user, { value: 75, measuredAt: new Date(AT) });
    await post({ event: "insert", ...weighIn() });
    await post({
      event: "insert",
      ...weighIn({ date: "2025-03-02T06:00:00.000Z" }),
    });
    const res = await post({ event: "delete", userId: 1, date: AT });
    expect(res.data.deleted).toBe(4);
    const left = await live("WEIGHT");
    expect(left.map((r) => r.source).sort()).toEqual(["EXTERNAL", "MANUAL"]);
    // Twice is nothing more.
    expect(
      (await post({ event: "delete", userId: 1, date: AT })).data.deleted,
    ).toBe(0);
    await post({ event: "insert", ...weighIn() });
    expect(await live("WEIGHT")).toHaveLength(3);
  });

  it("delete leaves CSV rows, another token's rows and other users alone", async () => {
    await csv(CSV + CSV_ROW);
    await makeMeasurement(user, {
      source: "EXTERNAL",
      externalId: "bridge-1",
      measuredAt: new Date(AT),
      ingestTokenId: token.tokenId,
    });
    await post({ event: "delete", userId: 1, date: AT });
    expect(await live()).toHaveLength(5);

    await prisma.measurement.deleteMany({ where: { userId: user.id } });
    await post({ event: "insert", ...weighIn() });
    const other = await makeToken(user, { permissions: [SCOPE] });
    await post({ event: "delete", userId: 1, date: AT }, { auth: other });
    await post({ event: "delete", userId: 2, date: AT });
    expect(await live()).toHaveLength(4);
  });

  it("clear deletes nothing and says so", async () => {
    await post({ event: "insert", ...weighIn() });
    const res = await post({ event: "clear", userId: 1 });
    expect(res.status).toBe(200);
    expect(res.data.deleted).toBe(0);
    expect(await live()).toHaveLength(4);
  });
});

it("reads a whole history in one post", async () => {
  const day = 86_400_000;
  const start = new Date("2024-01-01T06:00:00Z").getTime();
  const measurements = Array.from({ length: 400 }, (_, i) =>
    weighIn({ id: i, date: new Date(start + i * day).toISOString() }),
  );
  const res = await post({ event: "insert", measurements });
  expect(res.data).toMatchObject({ weighIns: 400, inserted: 1600 });
  const again = await post({ event: "update", measurements });
  expect(again.data).toMatchObject({ inserted: 0, unchanged: 1600 });
});
