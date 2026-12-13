/**
 * The person's own night rating end to end: one row per wake day, a second
 * rating replaces the first, a rating deleted as a reading comes back when
 * the night is rated again, the night view reads it, a future night is
 * refused, and the sleep module gate holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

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

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const TZ = "Europe/Berlin";
const NIGHT = "2026-03-10";
const WAKE = new Date("2026-03-10T05:30:00.000Z");

async function seed() {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "rater",
      email: "rater@example.test",
      role: "USER",
      timezone: TZ,
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  // One night: 23:30 to 06:30 local, three stages ending at the wake.
  await prisma.measurement.createMany({
    data: [
      { end: "2026-03-10T01:00:00.000Z", minutes: 150, stage: "CORE" },
      { end: "2026-03-10T03:30:00.000Z", minutes: 150, stage: "DEEP" },
      { end: WAKE.toISOString(), minutes: 120, stage: "REM" },
    ].map((s, i) => ({
      userId: user.id,
      type: "SLEEP_DURATION" as const,
      value: s.minutes,
      unit: "minutes",
      source: "APPLE_HEALTH" as const,
      measuredAt: new Date(s.end),
      externalId: `n-${i}`,
      sleepStage: s.stage as "CORE" | "DEEP" | "REM",
    })),
  });
  return user;
}

async function put(body: unknown) {
  const { PUT } = await import("@/app/api/sleep/rating/route");
  return PUT(
    new NextRequest("http://localhost/api/sleep/rating", {
      method: "PUT",
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
    }),
  );
}

async function nightRating(date: string) {
  const { GET } = await import("@/app/api/sleep/night/route");
  const res = await GET(
    new NextRequest(`http://localhost/api/sleep/night?date=${date}`),
  );
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: { rating: number | null } }).data
    .rating;
}

describe("PUT /api/sleep/rating", () => {
  it("keeps one row per night, replaced in place, at the night's wake", async () => {
    const user = await seed();
    expect(await nightRating(NIGHT)).toBeNull();

    const first = await put({ date: NIGHT, rating: 2 });
    expect(first.status).toBe(201);
    expect(await nightRating(NIGHT)).toBe(2);

    const again = await put({ date: NIGHT, rating: 4 });
    expect(again.status).toBe(200);
    expect(await nightRating(NIGHT)).toBe(4);

    const rows = await getPrismaClient().measurement.findMany({
      where: { userId: user.id, type: "SLEEP_QUALITY_SELF" },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      value: 4,
      unit: "score",
      source: "MANUAL",
      externalId: `sleep-rating:${NIGHT}`,
      deletedAt: null,
    });
    expect(rows[0].measuredAt.toISOString()).toBe(WAKE.toISOString());
    expect(rows[0].syncVersion).toBe(2);
  });

  it("comes back after the person deletes the reading, as a new rating", async () => {
    const user = await seed();
    await put({ date: NIGHT, rating: 3 });
    const prisma = getPrismaClient();
    const row = await prisma.measurement.findFirstOrThrow({
      where: { userId: user.id, type: "SLEEP_QUALITY_SELF" },
    });
    const now = new Date();
    await prisma.measurement.update({
      where: { id: row.id },
      data: { deletedAt: now, deletedByPersonAt: now },
    });
    expect(await nightRating(NIGHT)).toBeNull();

    expect((await put({ date: NIGHT, rating: 5 })).status).toBe(201);
    expect(await nightRating(NIGHT)).toBe(5);
    const back = await prisma.measurement.findUniqueOrThrow({
      where: { id: row.id },
    });
    expect(back.deletedAt).toBeNull();
    expect(back.deletedByPersonAt).toBeNull();
  });

  it("files an audit row for the record", async () => {
    const user = await seed();
    await put({ date: NIGHT, rating: 4 });
    const audit = await getPrismaClient().auditLog.findFirst({
      where: { action: "sleep.rating.save" },
    });
    expect(audit?.userId).toBe(user.id);
  });

  it("rates a day without a night at noon local time", async () => {
    const user = await seed();
    expect((await put({ date: "2026-03-05", rating: 1 })).status).toBe(201);
    const row = await getPrismaClient().measurement.findFirstOrThrow({
      where: { userId: user.id, externalId: "sleep-rating:2026-03-05" },
    });
    expect(row.measuredAt.toISOString()).toBe("2026-03-05T11:00:00.000Z");
  });

  it("refuses a future night, a level off the scale and a malformed day", async () => {
    await seed();
    const future = await put({ date: "2999-01-01", rating: 3 });
    expect(future.status).toBe(422);
    expect(
      ((await future.json()) as { meta?: { errorCode?: string } }).meta
        ?.errorCode,
    ).toBe("sleep.rating.future_night");
    expect((await put({ date: NIGHT, rating: 6 })).status).toBe(422);
    expect((await put({ date: NIGHT, rating: 2.5 })).status).toBe(422);
    expect((await put({ date: "2026-02-30", rating: 3 })).status).toBe(422);
    // At most a year back: a night older than that is no diary entry.
    const old = await put({ date: "1900-01-01", rating: 3 });
    expect(old.status).toBe(422);
    expect(
      ((await old.json()) as { meta?: { errorCode?: string } }).meta?.errorCode,
    ).toBe("sleep.rating.too_old");
  });

  it("is closed while the sleep module is off", async () => {
    const user = await seed();
    await getPrismaClient().user.update({
      where: { id: user.id },
      data: { modulePreferencesJson: { sleep: false } },
    });
    expect((await put({ date: NIGHT, rating: 3 })).status).toBe(403);
  });
});
