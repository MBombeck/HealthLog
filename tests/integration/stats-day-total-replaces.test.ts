/**
 * `replaces` on the `stats:` day totals of `POST /api/measurements/batch`
 * (`src/lib/measurements/day-total-replaces.ts`), through the real route and
 * against a real Postgres: a half-known day total never replaces a full one,
 * an app that does not send the field keeps the last word, and nothing but a
 * day total reads it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST } from "@/app/api/measurements/batch/route";
import { lockMeasurementUser } from "@/lib/export/restore-lock";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const prisma = getPrismaClient();
beforeEach(() => truncateAllTables(prisma));

const LOWER = "lower_than_stored";
const STEPS = "HKQuantityTypeIdentifierStepCount";
const DISTANCE = "HKQuantityTypeIdentifierDistanceWalkingRunning";
const T1 = "2026-12-20T08:00:00.000Z";
const T2 = "2026-12-20T09:00:00.000Z";
const T3 = "2026-12-20T10:00:00.000Z";

interface Extra {
  replaces?: number | number[] | null;
  computedAt?: string;
  day?: string;
}

function total(
  hkIdentifier: string,
  unit: string,
  value: number,
  { day = "2026-12-19", ...extra }: Extra = {},
) {
  return {
    hkIdentifier,
    value,
    unit,
    startDate: `${day}T00:00:00.000Z`,
    endDate: `${day}T20:00:00.000Z`,
    externalId: `stats:${hkIdentifier}:${day}`,
    ...extra,
  };
}
const steps = (value: number, extra?: Extra) =>
  total(STEPS, "count", value, extra);

async function person() {
  const user = await makeUser({ timezone: "UTC" });
  return { user, session: await makeSession(user) };
}

async function send(auth: RouteAuth, entries: unknown[]) {
  const res = await callRoute<{
    entries: Array<{ status: string; reason?: string }>;
  }>(POST, {
    method: "POST",
    route: "/api/measurements/batch",
    auth,
    body: { entries },
  });
  expect(res.status).toBe(200);
  return res.data.entries.map((e) => e.reason ?? e.status);
}

const live = async (userId: string) =>
  (
    await prisma.measurement.findMany({
      where: { userId, deletedAt: null },
      orderBy: { value: "asc" },
      select: { value: true },
    })
  ).map((r) => r.value);

describe("replaces on a stats: day total", () => {
  it("a new device does not lower a day it never sent, and the rest of the batch lands", async () => {
    const { user, session } = await person();
    await send(session, [steps(9123, { replaces: null })]);
    expect(
      await send(session, [
        steps(300, { replaces: null }),
        steps(4000, { replaces: null, day: "2026-12-18" }),
      ]),
    ).toEqual([LOWER, "inserted"]);
    expect(await send(session, [steps(0, { replaces: null })])).toEqual([
      LOWER,
    ]);
    expect(await live(user.id)).toEqual([4000, 9123]);
    expect(await send(session, [steps(9200, { replaces: null })])).toEqual([
      "updated",
    ]);
  });

  it("the same device lowers its own figure, in the stored unit and down to 0", async () => {
    const { user, session } = await person();
    const distance = (value: number, extra?: Extra) =>
      total(DISTANCE, "m", value, extra);
    await send(session, [
      steps(9123, { replaces: null }),
      distance(6123.456789, { replaces: null }),
    ]);
    expect(
      await send(session, [
        steps(0, { replaces: 9123 }),
        distance(100.25, { replaces: 6123.456789 }),
      ]),
    ).toEqual(["updated", "updated"]);
    expect(await live(user.id)).toEqual([0, 100.25]);
    expect(
      await send(session, [distance(50, { replaces: 6123.456789 })]),
    ).toEqual([LOWER]);
  });

  it("takes a short list, each figure in the stored unit", async () => {
    const { user, session } = await person();
    await send(session, [
      total(DISTANCE, "m", 6123.456789, { replaces: null }),
    ]);
    const lower = (replaces: number[]) =>
      send(session, [total(DISTANCE, "m", 100, { replaces })]);
    expect(await lower([5000, 7000])).toEqual([LOWER]);
    expect(await lower([5000, 6123.456789])).toEqual(["updated"]);
    expect(await live(user.id)).toEqual([100]);
  });

  it("an app that does not send the field overwrites as before", async () => {
    const { user, session } = await person();
    await send(session, [steps(9123)]);
    expect(await send(session, [steps(300)])).toEqual(["updated"]);
    expect(await send(session, [steps(0)])).toEqual(["updated"]);
    expect(await live(user.id)).toEqual([0]);
  });

  it("holds together with computedAt: both have to admit the figure", async () => {
    const { user, session } = await person();
    await send(session, [steps(9123, { replaces: null, computedAt: T2 })]);
    expect(
      await send(session, [steps(300, { replaces: 9123, computedAt: T1 })]),
    ).toEqual(["stale"]);
    expect(
      await send(session, [steps(300, { replaces: 9000, computedAt: T3 })]),
    ).toEqual([LOWER]);
    expect(
      await send(session, [steps(300, { replaces: 9123, computedAt: T3 })]),
    ).toEqual(["updated"]);
    expect(await live(user.id)).toEqual([300]);
  });

  it("a total sent again unchanged keeps out what was computed before that", async () => {
    const { user, session } = await person();
    const row = () =>
      prisma.measurement.findMany({
        where: { userId: user.id },
        select: { value: true, syncVersion: true, updatedAt: true },
      });
    await send(session, [steps(1000, { computedAt: T1 })]);
    const before = await row();
    expect(await send(session, [steps(1000, { computedAt: T3 })])).toEqual([
      "updated",
    ]);
    // Only the time moved, nothing a device would fetch.
    expect(await row()).toEqual(before);
    expect(await send(session, [steps(500, { computedAt: T2 })])).toEqual([
      "stale",
    ]);
  });

  it("a time from a clock that runs ahead holds no later total", async () => {
    const { user, session } = await person();
    const ahead = "2031-01-01T00:00:00.000Z";
    const now = () => new Date(Date.now() + 1000).toISOString();
    await send(session, [steps(500, { computedAt: ahead })]);
    expect(await send(session, [steps(700, { computedAt: now() })])).toEqual([
      "updated",
    ]);
    // One stored before the rule says nothing either.
    await prisma.measurement.updateMany({
      where: { userId: user.id },
      data: { statsComputedAt: new Date(ahead) },
    });
    expect(await send(session, [steps(900, { computedAt: T1 })])).toEqual([
      "updated",
    ]);
    expect(await live(user.id)).toEqual([900]);
  });

  it("compares and writes in one step", async () => {
    const { user, session } = await person();
    await send(session, [steps(1000)]);
    const waiting = await prisma.$transaction(
      async (tx) => {
        await lockMeasurementUser(tx, user.id);
        await tx.measurement.updateMany({
          where: { userId: user.id },
          data: { value: 9000 },
        });
        const sent = send(session, [steps(500, { replaces: 1000 })]);
        await new Promise((r) => setTimeout(r, 1500));
        return { sent };
      },
      { timeout: 20_000 },
    );
    expect(await waiting.sent).toEqual([LOWER]);
    expect(await live(user.id)).toEqual([9000]);
  });

  it("is not read on a heart-rate window, whose mean is no smaller knowledge", async () => {
    const { user, session } = await person();
    const pulse = (value: number) => ({
      hkIdentifier: "HKQuantityTypeIdentifierHeartRate",
      value,
      unit: "count/min",
      startDate: "2026-12-19T14:00:00.000Z",
      endDate: "2026-12-19T14:10:00.000Z",
      externalId:
        "stats:HKQuantityTypeIdentifierHeartRate:2026-12-19T14:00:00.000Z",
      replaces: null,
    });
    await send(session, [pulse(90)]);
    expect(await send(session, [pulse(60)])).toEqual(["updated"]);
    expect(await live(user.id)).toEqual([60]);
  });
});
