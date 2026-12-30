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
import { POST as restoreMeasurements } from "@/app/api/measurements/restore/route";
import { PUT as putMood } from "@/app/api/mood-entries/[id]/route";
import {
  logMcpBloodPressure,
  logMcpMeasurement,
  logMcpMood,
} from "@/lib/mcp/writes";
import { reconcileExternalMeasurements } from "@/lib/measurements/reconcile-external-measurement";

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

describe("a deleted blood pressure that made room", () => {
  it("comes back whole, pulse included", async () => {
    const prisma = getPrismaClient();
    const reading = (measuredAt: Date) =>
      Promise.all(
        (
          [
            ["BLOOD_PRESSURE_SYS", 140],
            ["BLOOD_PRESSURE_DIA", 90],
            ["PULSE", 66],
          ] as const
        ).map(([type, value]) =>
          prisma.measurement.create({
            data: {
              userId,
              type,
              value,
              unit: "x",
              source: "MANUAL",
              measuredAt,
            },
          }),
        ),
      );
    const gone = await reading(EIGHT);
    const [systolic] = await reading(NINE);
    await prisma.measurement.updateMany({
      where: { id: { in: gone.map((row) => row.id) } },
      data: { deletedAt: DELETED, deletedByPersonAt: DELETED },
    });
    const moved = await edit(putMeasurement, systolic.id, {
      measuredAt: EIGHT.toISOString(),
    });
    expect(moved.status).toBe(200);
    const undone = await edit(restoreMeasurements, "restore", {
      ids: [gone[0].id],
    });
    expect(undone.body.data).toEqual({ restored: 3 });
  });
});

describe("a sample deleted in Apple Health that is back", () => {
  const write = (type: "WEIGHT", externalId: string, value: number) => ({
    userId,
    type,
    value,
    unit: "kg",
    source: "APPLE_HEALTH" as const,
    measuredAt: EIGHT,
    externalId,
  });

  it("does not delete the live reading on its instant", async () => {
    const prisma = getPrismaClient();
    await prisma.measurement.create({
      data: {
        ...write("WEIGHT", "sample-a", 81),
        deletedAt: DELETED,
        appleHealthDeletedAt: DELETED,
      },
    });
    const live = await prisma.measurement.create({
      data: { ...write("WEIGHT", "sample-b", 80), measuredAt: NINE },
    });
    await edit(putMeasurement, live.id, { measuredAt: EIGHT.toISOString() });
    const [verdict] = await prisma.$transaction((tx) =>
      reconcileExternalMeasurements(tx, [write("WEIGHT", "sample-a", 81)], {
        exactExternalMatch: "duplicate",
      }),
    );
    expect(verdict).toMatchObject({
      status: "duplicate",
      row: { id: live.id },
    });
    const rows = await prisma.measurement.findMany({
      where: { userId, deletedAt: null },
      select: { id: true, value: true, measuredAt: true },
    });
    expect(rows).toEqual([{ id: live.id, value: 80, measuredAt: EIGHT }]);
  });
});

describe("a provider whose values move on by an hour under their ids", () => {
  it("keeps all of them", async () => {
    const prisma = getPrismaClient();
    const sync = (from: number, values: number[]) =>
      prisma.$transaction((tx) =>
        reconcileExternalMeasurements(
          tx,
          values.map((value, i) => ({
            userId,
            type: "PULSE" as const,
            value,
            unit: "bpm",
            source: "WITHINGS" as const,
            externalId: `reading-${i}`,
            measuredAt: new Date(EIGHT.getTime() + (from + i) * 3_600_000),
          })),
          { exactExternalMatch: "update" },
        ),
      );
    await sync(0, [61, 62, 63]);
    await sync(1, [72, 73, 74]);
    const live = await prisma.measurement.findMany({
      where: { userId, deletedAt: null },
      orderBy: { measuredAt: "asc" },
      select: { value: true },
    });
    expect(live.map((row) => row.value)).toEqual([72, 73, 74]);
  });
});

describe("a key an assistant used for a value that was deleted", () => {
  it("writes the value again instead of calling it logged", async () => {
    const prisma = getPrismaClient();
    const log = async () => [
      (
        await logMcpMeasurement({
          userId,
          type: "WEIGHT",
          value: 80,
          measuredAt: EIGHT,
          idempotencyKey: "same-weight-key",
        })
      ).status,
      (
        await logMcpBloodPressure({
          userId,
          systolic: 121,
          diastolic: 79,
          measuredAt: EIGHT,
          idempotencyKey: "same-pressure-key",
        })
      ).status,
      (await logMcpMood({ userId, score: 4, idempotencyKey: "same-mood-key" }))
        .status,
    ];
    expect(await log()).toEqual(["written", "written", "written"]);
    expect(await log()).toEqual([
      "already_logged",
      "already_logged",
      "already_logged",
    ]);
    const gone = { where: { userId }, data: { deletedAt: DELETED } };
    await prisma.measurement.updateMany(gone);
    await prisma.moodEntry.updateMany(gone);
    expect(await log()).toEqual(["written", "written", "written"]);
    const live = { where: { userId, deletedAt: null } };
    expect(await prisma.measurement.count(live)).toBe(3);
    expect(await prisma.moodEntry.count(live)).toBe(1);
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
