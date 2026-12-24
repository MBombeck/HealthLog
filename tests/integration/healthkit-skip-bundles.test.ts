/**
 * `skipBundles` over the life of a direct connection, against real Postgres.
 *
 * The phone leaves readings out on the word of this list, so what is pinned
 * here is that no day falls between the two sides: a span starts at the first
 * delivered reading, ends at the last one when deliveries stop for any
 * reason, and neither bound moves afterwards, not when readings are deleted,
 * not when the connection comes back.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";
import { loadHealthKitSkipBundles } from "@/lib/integrations/healthkit-skip-periods";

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
let userId: string;

beforeEach(async () => {
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const owner = await prisma.user.create({
    data: {
      username: "skip-bundles",
      email: "skip-bundles@example.test",
      timezone: "UTC",
      role: "ADMIN",
    },
  });
  userId = owner.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
});

const DAY = 86_400_000;
const NOW = new Date("2026-12-20T12:00:00.000Z");
const day = (n: number, base = NOW) => new Date(base.getTime() - n * DAY);
const BODY_MASS = "HKQuantityTypeIdentifierBodyMass";
const BODY_FAT = "HKQuantityTypeIdentifierBodyFatPercentage";
const BUNDLE = "com.withings.wiScaleNG";

async function connect(at = NOW) {
  await prisma.withingsConnection.create({
    data: {
      userId,
      withingsUserId: "w-1",
      accessToken: "x",
      refreshToken: "y",
      tokenExpiresAt: new Date(at.getTime() + DAY),
      scope: "user.metrics,user.activity",
    },
  });
  await ledger("connected", at);
}

async function ledger(state: string, at: Date, extra = {}) {
  const data = {
    state,
    lastAttemptAt: at,
    lastSuccessAt: at,
    ...extra,
  };
  await prisma.integrationStatus.upsert({
    where: { userId_integration: { userId, integration: "withings" } },
    create: { userId, integration: "withings", ...data },
    update: data,
  });
}

async function deliver(type: MeasurementType, ...days: Date[]) {
  await prisma.measurement.createMany({
    data: days.map((measuredAt) => ({
      userId,
      type,
      value: 70,
      unit: "kg",
      source: "WITHINGS" as const,
      externalId: `withings:${type}:${measuredAt.toISOString()}`,
      measuredAt,
    })),
  });
}

/** Weekly readings from `from` days ago to `to` days ago, both included. */
const weekly = (from: number, to: number, base = NOW) => {
  const out = [];
  for (let n = from; n > to; n -= 7) out.push(day(n, base));
  return [...out, day(to, base)];
};

const load = (now = NOW) => loadHealthKitSkipBundles(userId, now);

describe("skipBundles", () => {
  it("is served by the route, an empty list without a direct integration", async () => {
    const { GET } = await import("@/app/api/integrations/healthkit/route");
    const read = async () => {
      const res = await (
        GET as unknown as (r: NextRequest) => Promise<Response>
      )(new NextRequest("http://localhost/api/integrations/healthkit"));
      expect(res.status).toBe(200);
      return (await res.json()) as { data: { skipBundles: unknown } };
    };
    expect((await read()).data.skipBundles).toEqual([]);

    // The route reads the clock itself.
    const now = new Date();
    await connect(now);
    await deliver("WEIGHT", ...weekly(100, 1, now));
    await prisma.healthKitSkipPeriod.create({
      data: {
        userId,
        source: "OURA",
        type: "SLEEP_DURATION",
        since: day(300, now),
        until: day(200, now),
        lastDeliveredAt: day(200, now),
      },
    });
    const body = await read();
    contractExample("integrations-healthkit", "response", body);
    expect(body.data.skipBundles).toEqual([
      {
        bundleId: "com.ouraring.oura",
        types: ["HKCategoryTypeIdentifierSleepAnalysis"],
        since: day(300, now).toISOString(),
        until: day(200, now).toISOString(),
      },
      {
        bundleId: BUNDLE,
        types: [BODY_MASS],
        since: day(100, now).toISOString(),
      },
    ]);
  });

  it("names a connected source's delivered types from the first reading on", async () => {
    await connect();
    // Connected, nothing delivered yet: nothing may be left out.
    expect(await load()).toEqual([]);
    await deliver("WEIGHT", ...weekly(400, 1));
    await deliver("BODY_FAT", ...weekly(400, 1));
    await deliver("SLEEP_DURATION", ...weekly(30, 1));
    // Never named: sent over every app at once.
    await deliver("ACTIVITY_STEPS", ...weekly(30, 1));
    await deliver("PULSE", ...weekly(30, 1));
    // Silent for two weeks: the phone keeps sending it.
    await deliver("BONE_MASS", ...weekly(400, 20));
    expect(await load()).toEqual([
      {
        bundleId: BUNDLE,
        types: [BODY_FAT, BODY_MASS],
        since: day(400).toISOString(),
      },
      {
        bundleId: BUNDLE,
        types: ["HKCategoryTypeIdentifierSleepAnalysis"],
        since: day(30).toISOString(),
      },
    ]);
  });

  it("starts after an old gap, which only the phone may have readings for", async () => {
    await connect();
    // Delivered years ago, disconnected for six months, delivering again.
    await deliver("WEIGHT", ...weekly(700, 400), ...weekly(220, 1));
    expect(await load()).toEqual([
      {
        bundleId: BUNDLE,
        types: [BODY_MASS],
        since: day(220).toISOString(),
      },
    ]);
  });

  it("gives both halves of a blood pressure one span, and none to a half", async () => {
    await connect();
    await deliver("BLOOD_PRESSURE_SYS", ...weekly(100, 1));
    expect(await load()).toEqual([]);
    await deliver("BLOOD_PRESSURE_DIA", ...weekly(60, 4));
    const pair = {
      bundleId: BUNDLE,
      types: [
        "HKQuantityTypeIdentifierBloodPressureDiastolic",
        "HKQuantityTypeIdentifierBloodPressureSystolic",
      ],
      since: day(60).toISOString(),
    };
    expect(await load()).toEqual([pair]);
    await prisma.syncExclusion.create({
      data: { userId, source: "WITHINGS", type: "BLOOD_PRESSURE_DIA" },
    });
    expect(await load()).toEqual([{ ...pair, until: day(4).toISOString() }]);
  });

  it("does not move since when older readings arrive or the first ones go", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 1));
    const first = await load();
    await deliver("WEIGHT", day(107));
    expect(await load()).toEqual(first);
    await prisma.measurement.deleteMany({
      where: { userId, measuredAt: { lt: day(50) } },
    });
    expect(await load()).toEqual(first);
  });

  it("ends the span at the last delivered reading on a disconnect, and keeps it there", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 3));
    await load();
    await prisma.withingsConnection.deleteMany({ where: { userId } });
    await ledger("disconnected", NOW);
    const ended = [
      {
        bundleId: BUNDLE,
        types: [BODY_MASS],
        since: day(100).toISOString(),
        until: day(3).toISOString(),
      },
    ];
    expect(await load()).toEqual(ended);
    // What the person deletes afterwards must not come back from the phone.
    await prisma.measurement.deleteMany({ where: { userId } });
    expect(await load()).toEqual(ended);
    expect(await load(new Date(NOW.getTime() + 90 * DAY))).toEqual(ended);
  });

  it("ends at the last seen reading even when the readings went first", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 3));
    await load();
    await prisma.measurement.deleteMany({ where: { userId } });
    await prisma.withingsConnection.deleteMany({ where: { userId } });
    await ledger("disconnected", NOW);
    expect((await load())[0]!.until).toBe(day(3).toISOString());
  });

  it("opens a new span after a gap and leaves the gap to the phone", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 3));
    await load();
    await ledger("error_reauth", NOW, { failingSinceAt: NOW });
    expect((await load())[0]!.until).toBe(day(3).toISOString());

    // Signed in again: nothing new yet, so nothing new is left out.
    const later = new Date(NOW.getTime() + 5 * DAY);
    await ledger("connected", later, { failingSinceAt: null });
    expect(await load(later)).toHaveLength(1);

    const back = new Date(NOW.getTime() + 4 * DAY);
    await deliver("WEIGHT", back);
    expect(await load(later)).toEqual([
      {
        bundleId: BUNDLE,
        types: [BODY_MASS],
        since: day(100).toISOString(),
        until: day(3).toISOString(),
      },
      { bundleId: BUNDLE, types: [BODY_MASS], since: back.toISOString() },
    ]);
  });

  it("ends an open span at a gap nobody read, and leaves the gap to the phone", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 1));
    await deliver("BODY_FAT", ...weekly(100, 1));
    await deliver("BLOOD_PRESSURE_SYS", ...weekly(100, 1));
    await deliver("BLOOD_PRESSURE_DIA", ...weekly(100, 1));
    await load();

    // Ninety days without a read. Weight went on for a week, stopped, came
    // back twice; one half of the pressure stopped a week before the other.
    const later = new Date(NOW.getTime() + 90 * DAY);
    await ledger("connected", later);
    await deliver("WEIGHT", day(-6));
    await deliver("WEIGHT", ...weekly(50, 45, later), ...weekly(8, 1, later));
    await deliver("BLOOD_PRESSURE_SYS", day(-6), ...weekly(8, 1, later));
    await deliver("BLOOD_PRESSURE_DIA", ...weekly(9, 1, later));
    // Body fat was delivered throughout; the person deleted most of it.
    await deliver("BODY_FAT", ...weekly(89, 1, later));
    await prisma.measurement.updateMany({
      where: {
        type: "BODY_FAT",
        measuredAt: { gt: NOW, lt: day(5, later) },
      },
      data: { deletedAt: later, deletedByPersonAt: later },
    });

    const spans = await load(later);
    const of = (type: string) =>
      spans
        .filter((span) => span.types.includes(type))
        .map(({ since, until }) => ({ since, until }));
    expect(of(BODY_MASS)).toEqual([
      { since: day(100).toISOString(), until: day(-6).toISOString() },
      { since: day(8, later).toISOString(), until: undefined },
    ]);
    expect(of("HKQuantityTypeIdentifierBloodPressureSystolic")).toEqual([
      { since: day(100).toISOString(), until: day(1).toISOString() },
      { since: day(8, later).toISOString(), until: undefined },
    ]);
    expect(of(BODY_FAT)).toEqual([
      { since: day(100).toISOString(), until: undefined },
    ]);
    // Settled: a second read moves nothing.
    expect(await load(later)).toEqual(spans);
  });

  it("ends a blood pressure where its first half stopped, not where the other paused", async () => {
    await connect();
    await deliver("BLOOD_PRESSURE_SYS", ...weekly(100, 1));
    await deliver("BLOOD_PRESSURE_DIA", ...weekly(100, 1));
    await load();
    const later = new Date(NOW.getTime() + 90 * DAY);
    await ledger("connected", later);
    await deliver("BLOOD_PRESSURE_DIA", ...weekly(-6, -20));
    await deliver("BLOOD_PRESSURE_SYS", ...weekly(-6, -34), day(1, later));
    expect((await load(later)).map((span) => span.until)).toEqual([
      day(-20).toISOString(),
    ]);
  });

  it("does not stretch a span over an unread gap when the source is down again", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 1));
    await load();
    const later = new Date(NOW.getTime() + 90 * DAY);
    await deliver("WEIGHT", ...weekly(8, 1, later));
    await ledger("error_reauth", later, { failingSinceAt: later });
    expect(await load(later)).toEqual([
      {
        bundleId: BUNDLE,
        types: [BODY_MASS],
        since: day(100).toISOString(),
        until: day(1).toISOString(),
      },
    ]);
  });

  it("rides out a short provider failure and ends after a day of it", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 1));
    await load();
    await ledger("error_transient", NOW, {
      failingSinceAt: new Date(NOW.getTime() - 3 * 3_600_000),
    });
    expect((await load())[0]!.until).toBeUndefined();
    await ledger("error_transient", NOW, {
      failingSinceAt: new Date(NOW.getTime() - 25 * 3_600_000),
    });
    expect((await load())[0]!.until).toBe(day(1).toISOString());
  });

  it("ends a type that fell silent, or that the person switched off, alone", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 1));
    await deliver("BODY_FAT", ...weekly(100, 10));
    await load();
    const later = new Date(NOW.getTime() + 6 * DAY);
    await ledger("connected", later);
    await deliver("WEIGHT", later);
    const silent = await load(later);
    expect(silent.find((b) => b.types.includes(BODY_FAT))?.until).toBe(
      day(10).toISOString(),
    );
    expect(
      silent.find((b) => b.types.includes(BODY_MASS))?.until,
    ).toBeUndefined();

    await prisma.syncExclusion.create({
      data: { userId, source: "WITHINGS", type: "WEIGHT" },
    });
    expect(
      (await load(later)).find((b) => b.types.includes(BODY_MASS))?.until,
    ).toBe(later.toISOString());
  });

  it("opens one span when two reads race", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 1));
    const [a, b] = await Promise.all([load(), load()]);
    expect(a).toEqual(b);
    expect(await prisma.healthKitSkipPeriod.count({ where: { userId } })).toBe(
      1,
    );
  });

  it("starts over once all data is deleted", async () => {
    await connect();
    await deliver("WEIGHT", ...weekly(100, 1));
    await load();
    const { WIPE_MODELS } = await import("@/lib/data-wipe/wipe-plan");
    expect(WIPE_MODELS).toContain("HealthKitSkipPeriod");
    await prisma.measurement.deleteMany({ where: { userId } });
    await prisma.healthKitSkipPeriod.deleteMany({ where: { userId } });
    expect(await load()).toEqual([]);
    await deliver("WEIGHT", day(2));
    expect((await load())[0]!.since).toBe(day(2).toISOString());
  });
});
