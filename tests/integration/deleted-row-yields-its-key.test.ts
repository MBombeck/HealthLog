/**
 * A deleted row does not refuse a live one.
 *
 * Readings, mood entries and custom metrics are deleted by a mark, and their
 * unique keys hold for marked rows too. So a time or a name that nothing on
 * screen holds was refused, or answered with an error, by a row the person had
 * deleted. Real Postgres, because the key is the whole point.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { PATCH as patchCustomMetric } from "@/app/api/custom-metrics/[id]/route";
import { PUT as putMeasurement } from "@/app/api/measurements/[id]/route";
import { PUT as putMood } from "@/app/api/mood-entries/[id]/route";
import { logMcpBloodPressure, logMcpMeasurement } from "@/lib/mcp/writes";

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

const EIGHT = new Date("2026-06-01T06:00:00.000Z");
const NINE = new Date("2026-06-01T07:00:00.000Z");
const DELETED = new Date("2026-06-01T10:00:00.000Z");
let userId: string;

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const user = await prisma.user.create({
    data: {
      username: "yield",
      email: "yield@example.test",
      timezone: "Europe/Berlin",
    },
  });
  userId = user.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + 86_400_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) => Promise<Response>;

async function edit(handler: unknown, id: string, body: unknown) {
  const response = await (handler as Handler)(
    new NextRequest(`http://localhost/api/row/${id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id }) },
  );
  return { status: response.status, body: await response.json() };
}

const weight = (measuredAt: Date, value: number, deletedAt: Date | null) =>
  getPrismaClient().measurement.create({
    data: {
      userId,
      type: "WEIGHT",
      value,
      unit: "kg",
      source: "MANUAL",
      measuredAt,
      deletedAt,
    },
  });

describe("a time a deleted row holds", () => {
  it("takes a reading moved onto it, and the deletion can still be undone", async () => {
    const prisma = getPrismaClient();
    const gone = await weight(EIGHT, 81, DELETED);
    const kept = await weight(NINE, 80, null);
    const answer = await edit(putMeasurement, kept.id, {
      measuredAt: EIGHT.toISOString(),
    });
    expect(answer.status).toBe(200);
    const moved = await prisma.measurement.findUniqueOrThrow({
      where: { id: kept.id },
    });
    expect(moved.measuredAt).toEqual(EIGHT);
    const deleted = await prisma.measurement.findUniqueOrThrow({
      where: { id: gone.id },
    });
    expect(deleted.deletedAt).toEqual(DELETED);
    expect(deleted.value).toBe(81);
    expect(deleted.measuredAt.getTime() - EIGHT.getTime()).toBe(1);
  });

  it("still refuses a time a live reading holds", async () => {
    await weight(EIGHT, 81, null);
    const kept = await weight(NINE, 80, null);
    const answer = await edit(putMeasurement, kept.id, {
      measuredAt: EIGHT.toISOString(),
    });
    expect(answer.status).toBe(409);
  });

  it("takes a mood entry moved onto it", async () => {
    const prisma = getPrismaClient();
    const mood = (moodLoggedAt: Date, deletedAt: Date | null) =>
      prisma.moodEntry.create({
        data: {
          userId,
          date: "2026-06-01",
          mood: "GUT",
          score: 4,
          source: "MANUAL",
          moodLoggedAt,
          deletedAt,
        },
      });
    await mood(EIGHT, DELETED);
    const kept = await mood(NINE, null);
    const answer = await edit(putMood, kept.id, {
      moodLoggedAt: EIGHT.toISOString(),
    });
    expect(answer.status).toBe(200);
    const live = await prisma.moodEntry.findMany({
      where: { userId, deletedAt: null },
    });
    expect(live.map((row) => row.moodLoggedAt)).toEqual([EIGHT]);
  });

  it("takes a reading and a blood pressure an assistant logs again", async () => {
    const prisma = getPrismaClient();
    const log = async (key: string) => [
      await logMcpMeasurement({
        userId,
        type: "WEIGHT",
        value: 80,
        measuredAt: EIGHT,
        idempotencyKey: `yield-weight-${key}`,
      }),
      await logMcpBloodPressure({
        userId,
        systolic: 121,
        diastolic: 79,
        measuredAt: EIGHT,
        idempotencyKey: `yield-pressure-${key}`,
      }),
    ];
    await log("first");
    await prisma.measurement.updateMany({
      where: { userId },
      data: { deletedAt: DELETED },
    });
    const again = await log("second");
    expect(again.map((result) => result.status)).toEqual([
      "written",
      "written",
    ]);
    const live = await prisma.measurement.findMany({
      where: { userId, deletedAt: null },
    });
    expect(live).toHaveLength(3);
    expect(live.every((r) => r.measuredAt.getTime() === EIGHT.getTime())).toBe(
      true,
    );
  });
});

describe("a name a deleted custom metric holds", () => {
  it("can be given to another metric", async () => {
    const prisma = getPrismaClient();
    const metric = (name: string, deletedAt: Date | null) =>
      prisma.customMetric.create({
        data: { userId, name, unit: "cm", deletedAt },
      });
    const gone = await metric("Waist", DELETED);
    const kept = await metric("Waistline", null);
    const answer = await edit(patchCustomMetric, kept.id, { name: "Waist" });
    expect(answer.status).toBe(200);
    const deleted = await prisma.customMetric.findUniqueOrThrow({
      where: { id: gone.id },
    });
    expect(deleted.deletedAt).toEqual(DELETED);
  });
});
