/**
 * A day worked out again gets what it had when it ended. A read that fails, a
 * device that came later or a profile that changes meanwhile may not put
 * another number in its place.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const night = vi.hoisted(() => ({ fails: false }));
const sleepDebt = vi.hoisted(() => ({ fails: false }));
vi.mock("@/lib/insights/derived/native-sleep-debt", async (original) => {
  const real =
    await original<typeof import("@/lib/insights/derived/native-sleep-debt")>();
  return {
    ...real,
    loadNativeSleepDebt: (
      ...args: Parameters<typeof real.loadNativeSleepDebt>
    ) =>
      sleepDebt.fails
        ? Promise.reject(new Error("statement timeout"))
        : real.loadNativeSleepDebt(...args),
  };
});
vi.mock("@/lib/insights/derived/readiness-night", async (original) => {
  const real =
    await original<typeof import("@/lib/insights/derived/readiness-night")>();
  return {
    ...real,
    readNightVitals: (...args: Parameters<typeof real.readNightVitals>) =>
      night.fails
        ? Promise.reject(new Error("statement timeout"))
        : real.readNightVitals(...args),
  };
});

import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";
import { afterIdentityFieldsChanged } from "@/lib/auth/identity-change";
import { loadBaselineProfile } from "@/lib/insights/derived/baseline";
import { computeReadiness } from "@/lib/insights/derived/readiness";
import {
  reconsiderDailyResults,
  refreshDailyResults,
} from "@/lib/insights/daily-results/refresh";
import { shiftDateKey } from "@/lib/tz/format";

import {
  arrive,
  history,
  owner,
  run,
  settle,
  TODAY,
  TZ,
} from "../kit/daily-results";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const NOW = new Date(`${TODAY}T14:00:00.000Z`);

beforeEach(async () => {
  night.fails = false;
  sleepDebt.fails = false;
  vi.restoreAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await truncateAllTables(prisma);
});

const pass = (userId: string, since = Date.now() - 1_000, db = prisma) =>
  refreshDailyResults(db, userId, { now: NOW, since: new Date(since) });

const reading = (type: MeasurementType, value: number, unit: string) => ({
  one: (daysAgo: number) => ({
    type,
    value,
    unit,
    at: `${shiftDateKey(TODAY, -daysAgo)}T02:30:00.000Z`,
  }),
});

async function scores(userId: string, type: MeasurementType) {
  const rows = await prisma.measurement.findMany({
    where: { userId, type, source: "COMPUTED", deletedAt: null },
    orderBy: { externalId: "asc" },
  });
  return Object.fromEntries(
    rows.map((row) => [row.externalId!.split(":")[1], row.value]),
  );
}

/** The person's zone or birthday changes the way the profile page does it. */
async function change(
  userId: string,
  data: { timezone: string } | { dateOfBirth: Date },
): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data });
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  try {
    await afterIdentityFieldsChanged(userId, {
      timezone: "timezone" in data,
      anthropometrics: "dateOfBirth" in data,
    });
  } finally {
    vi.useRealTimers();
  }
}

describe("a stored readiness worked out again", () => {
  it.each([
    ["the night", night],
    ["the device's sleep debt", sleepDebt],
  ])("stays and comes up again when %s cannot be read", async (_name, read) => {
    const user = await owner();
    await history(user.id, 30);
    // Two poor nights, so that a blend without them reads better.
    const poor = reading("HEART_RATE_VARIABILITY", 12, "ms");
    const debt = reading("SLEEP_DEBT", 200, "min");
    await arrive(user.id, [poor.one(3), poor.one(2), debt.one(2)]);
    await pass(user.id, 0);
    const before = await scores(user.id, "RECOVERY_SCORE");
    await settle(user.id);
    await arrive(user.id, [
      reading("RESPIRATORY_RATE", 14, "breaths/min").one(2),
    ]);

    read.fails = true;
    const { failed } = await pass(user.id);
    expect(failed).toBeGreaterThan(0);
    expect(await scores(user.id, "RECOVERY_SCORE")).toEqual(before);
    // The page of a past day still answers with what it can read.
    const day = shiftDateKey(TODAY, -2);
    const page = await computeReadiness(
      user.id,
      await loadBaselineProfile(prisma, user.id),
      { now: new Date(`${day}T21:59:59.999Z`), tz: TZ, untilNow: true },
    );
    expect(page.status).toBe("ok");

    read.fails = false;
    const again = await pass(user.id);
    expect(again.failed).toBe(0);
    expect(again.outcomes.stored + again.outcomes.unchanged).toBeGreaterThan(0);
  });

  /** The nights before the first one with RMSSD. */
  const beforeDevice = async (userId: string) =>
    Object.fromEntries(
      Object.entries(await scores(userId, "RECOVERY_SCORE")).filter(
        ([day]) => day < shiftDateKey(TODAY, -3),
      ),
    );

  // What 1.50 left: no stamp, written in the morning, readings folded later.
  const fromBefore151 = async (userId: string) => {
    await prisma.$executeRaw`UPDATE measurements SET stats_computed_at = NULL, time_zone = NULL, updated_at = measured_at + interval '16 hours 45 minutes' WHERE user_id = ${userId} AND source = 'COMPUTED'`;
    await prisma.$executeRaw`UPDATE measurement_rollups SET computed_at = bucket_start + interval '20 hours' WHERE user_id = ${userId}`;
  };

  it.each([
    [
      "a change of the zone",
      (id: string) => change(id, { timezone: "Europe/Paris" }),
    ],
    [
      "a change of the birthday",
      (id: string) =>
        change(id, { dateOfBirth: new Date("1986-02-01T00:00:00.000Z") }),
    ],
    ["the update from 1.50", fromBefore151],
  ])(
    "keeps the HRV it had before a device with RMSSD, after %s",
    async (_name, happens) => {
      const user = await owner();
      await history(user.id, 40);
      const low = reading("HEART_RATE_VARIABILITY", 15, "ms");
      for (let i = 20; i >= 15; i -= 1) await arrive(user.id, [low.one(i)]);
      await pass(user.id, 0);
      const rmssd = reading("HRV_RMSSD", 40, "ms");
      await arrive(user.id, [rmssd.one(2), rmssd.one(1), rmssd.one(0)]);
      await settle(user.id);
      await pass(user.id);
      const before = await beforeDevice(user.id);
      expect(Math.min(...Object.values(before))).toBeLessThan(75);

      await happens(user.id);
      const { outcomes } = await pass(user.id);
      expect(outcomes.unchanged + outcomes.stored).toBeGreaterThan(30);
      expect(await beforeDevice(user.id)).toEqual(before);
    },
  );
});

describe("a birthday between a day and its next reading", () => {
  it("leaves the impulse and the strain of the day as they were", async () => {
    const user = await owner();
    await history(user.id, 10);
    await run(user, `${shiftDateKey(TODAY, -3)}T17:00:00.000Z`);
    const stored = async () => [
      (await prisma.strainTrimpCache.findMany({ where: { userId: user.id } }))
        .map((row) => `${row.day} ${row.dayTrimp}`)
        .sort(),
      await scores(user.id, "STRAIN_SCORE"),
    ];
    await pass(user.id, 0);
    const before = await stored();
    expect(before[0]).toHaveLength(1);
    await reconsiderDailyResults(prisma, user.id, NOW);
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2032-06-10T14:00:00.000Z"),
    });
    try {
      const { outcomes } = await pass(user.id);
      expect(outcomes.unchanged).toBeGreaterThan(0);
    } finally {
      vi.useRealTimers();
    }
    expect(await stored()).toEqual(before);
  });
});

describe("a profile that changes while a pass runs", () => {
  it("has every day read again", async () => {
    const energy = (userId: string) =>
      Promise.all(
        Array.from({ length: 10 }, (_, i) => shiftDateKey(TODAY, -i - 1)).map(
          (day, i) =>
            arrive(userId, [
              {
                type: "ACTIVE_ENERGY_BURNED",
                value: 100 + i * 20,
                unit: "kcal",
                at: `${day}T02:00:00.000Z`,
              },
              {
                type: "ACTIVE_ENERGY_BURNED",
                value: 300,
                unit: "kcal",
                at: `${day}T15:00:00.000Z`,
              },
            ]),
        ),
      );
    const user = await owner();
    await energy(user.id);
    let moved = false;
    const db = prisma.$extends({
      query: {
        strainTrimpCache: {
          async upsert({ args, query }) {
            if (!moved) {
              moved = true;
              await change(user.id, { timezone: "America/New_York" });
            }
            return query(args);
          },
        },
      },
    }) as unknown as PrismaClient;
    await pass(user.id, 0, db);
    expect(moved).toBe(true);
    await settle(user.id);
    await pass(user.id);

    const fresh = await owner("America/New_York");
    await energy(fresh.id);
    await pass(fresh.id, 0);
    const got = await scores(user.id, "STRAIN_SCORE");
    expect(Object.keys(got).length).toBeGreaterThan(5);
    expect(await scores(fresh.id, "STRAIN_SCORE")).toMatchObject(got);
  });
});
