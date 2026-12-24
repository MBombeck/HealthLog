/**
 * A rated night leaves the account in every file the app writes and comes
 * back as a rating, not as a stray reading.
 *
 * The rating has one writer (`writeSleepRating`), which keys the row on the
 * night (`sleep-rating:<wake day>`, MANUAL) so the night card, the morning
 * question and the coach find it. Neither the JSON export nor the portable
 * backup carries that key. So the JSON import routes the rows through the
 * same writer, and the restore puts the key back on a MANUAL row that lost
 * it. The generic ingest paths keep refusing the type: a batch POST of it is
 * still a 422.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as exportJson } from "@/app/api/export/route";
import { POST as importJson } from "@/app/api/import/route";
import { POST as postBatch } from "@/app/api/measurements/batch/route";
import { encrypt } from "@/lib/crypto";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { streamFullBackupJson } from "@/lib/export/full-backup-stream";
import { readSleepRatings, writeSleepRating } from "@/lib/sleep/rating";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { seedAdminSession } from "./backup-fixture";
import { cookieJar } from "./mock-next-headers";
import { POST as restore } from "./restore-job-driver";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/cache/invalidate", () => ({
  invalidateUserMedications: vi.fn(),
  invalidateUserData: vi.fn(),
  invalidateUserMeasurements: vi.fn(),
}));

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
const RATED = new Map([
  ["2026-09-13", 4],
  ["2026-09-14", 2],
]);
// The second night has no stage rows: its rating sits at noon of the day.
const WAKE = new Date("2026-09-13T05:15:00.000Z");

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
});

afterAll(async () => {
  await truncateAllTables(prisma);
});

async function seedRatedOwner(id?: string) {
  const owner = await makeUser({ timezone: TZ, ...(id ? { id } : {}) });
  await prisma.measurement.createMany({
    data: [
      { end: "2026-09-12T23:40:00.000Z", minutes: 70, stage: "DEEP" },
      { end: "2026-09-13T03:40:00.000Z", minutes: 240, stage: "CORE" },
      { end: WAKE.toISOString(), minutes: 95, stage: "REM" },
    ].map((s) => ({
      userId: owner.id,
      type: "SLEEP_DURATION" as const,
      value: s.minutes,
      unit: "minutes",
      source: "APPLE_HEALTH" as const,
      measuredAt: new Date(s.end),
      sleepStage: s.stage as "DEEP" | "CORE" | "REM",
      deviceType: "watch",
    })),
  });
  for (const [wakeDay, rating] of RATED) {
    await writeSleepRating({ userId: owner.id, wakeDay, rating, tz: TZ });
  }
  return owner;
}

async function ratingRows(userId: string) {
  return prisma.measurement.findMany({
    where: { userId, type: "SLEEP_QUALITY_SELF" },
    orderBy: { measuredAt: "asc" },
    select: {
      value: true,
      unit: true,
      source: true,
      externalId: true,
      measuredAt: true,
      deletedAt: true,
    },
  });
}

async function importInto(file: unknown) {
  const user = await makeUser({ timezone: TZ });
  const res = await callRoute<{ measurements: number; skipped: number }>(
    importJson,
    {
      method: "POST",
      route: "/api/import",
      body: file,
      auth: await makeSession(user),
    },
  );
  return { userId: user.id, res };
}

async function expectSameRatings(fromId: string, toId: string) {
  expect(await readSleepRatings(toId, [...RATED.keys()])).toEqual(RATED);
  expect(await ratingRows(toId)).toEqual(await ratingRows(fromId));
}

describe("the JSON import takes a rated night back as a rating", () => {
  it("from the JSON export", async () => {
    const owner = await seedRatedOwner();
    const exported = await callRoute<unknown>(exportJson, {
      method: "GET",
      route: "/api/export",
      query: { format: "json", type: "all" },
      auth: await makeSession(owner),
    });
    expect(exported.status).toBe(200);

    const { userId, res } = await importInto(exported.body);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await expectSameRatings(owner.id, userId);
  });

  it("from the portable backup, and a second pass writes nothing", async () => {
    const owner = await seedRatedOwner();
    let text = "";
    await streamFullBackupJson(prisma, owner.id, (chunk) => {
      text += chunk;
    });
    const file = JSON.parse(text);

    const { userId, res } = await importInto(file);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.data).toMatchObject({
      measurements: file.measurements.length,
      skipped: 0,
    });
    await expectSameRatings(owner.id, userId);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const again = await callRoute<{ measurements: number }>(importJson, {
      method: "POST",
      route: "/api/import",
      body: file,
      auth: await makeSession(user),
    });
    expect(again.status).toBe(200);
    expect(again.data.measurements).toBe(0);
    await expectSameRatings(owner.id, userId);
  });

  it("skips a row of the type that is not a rating, and a rating off the scale, without refusing the file", async () => {
    const { userId, res } = await importInto({
      measurements: [
        {
          type: "SLEEP_QUALITY_SELF",
          value: 4,
          unit: "score",
          measuredAt: "2026-09-13T05:15:00.000Z",
          source: "APPLE_HEALTH",
        },
        {
          type: "SLEEP_QUALITY_SELF",
          value: 2.7,
          unit: "score",
          measuredAt: "2026-09-14T10:00:00.000Z",
          source: "MANUAL",
        },
        {
          type: "WEIGHT",
          value: 80,
          unit: "kg",
          measuredAt: "2026-09-14T07:00:00.000Z",
        },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.data).toMatchObject({ measurements: 1, skipped: 2 });
    expect(await ratingRows(userId)).toEqual([]);
  });
});

describe("a backup restore keeps a rating a rating", () => {
  it.each(["portable-export", "disaster-recovery"] as const)(
    "through a %s file",
    async (purpose) => {
      await seedAdminSession(prisma);
      const owner = await seedRatedOwner("rating-restore-owner");
      const before = await ratingRows(owner.id);
      const { payload } = await buildFullBackupPayload(prisma, owner.id, {
        purpose,
      });

      await prisma.measurement.deleteMany({ where: { userId: owner.id } });
      const backup = await prisma.dataBackup.create({
        data: {
          userId: owner.id,
          type: "SLEEP_RATING_ROUND_TRIP",
          data: encrypt(JSON.stringify(payload)),
        },
      });
      const response = await restore(
        new Request(`http://localhost/api/admin/backups/${backup.id}/restore`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirm: "RESTORE" }),
        }) as never,
        { params: Promise.resolve({ id: backup.id }) },
      );
      expect(response.status, JSON.stringify(await response.json())).toBe(200);

      expect(await readSleepRatings(owner.id, [...RATED.keys()])).toEqual(
        RATED,
      );
      expect(await ratingRows(owner.id)).toEqual(before);
    },
  );
});

describe("the generic ingest keeps refusing the type", () => {
  it("a batch POST of a rating is refused", async () => {
    const user = await makeUser({ timezone: TZ });
    const res = await callRoute<unknown>(postBatch, {
      method: "POST",
      route: "/api/measurements/batch",
      body: {
        measurements: [
          {
            type: "SLEEP_QUALITY_SELF",
            value: 4,
            unit: "score",
            measuredAt: "2026-09-13T05:15:00.000Z",
            source: "MANUAL",
            externalId: "sleep-rating:2026-09-13",
          },
        ],
      },
      auth: await makeSession(user),
    });
    expect(res.status).toBe(422);
    expect(await ratingRows(user.id)).toEqual([]);
  });
});
