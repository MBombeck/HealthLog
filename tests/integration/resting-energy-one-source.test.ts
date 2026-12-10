/**
 * Resting energy is a day total that two sources write for the same day:
 * Apple Health and, since the Garmin import reads it, Garmin (Garmin Connect
 * also copies its own figure into Apple Health). Every reader that folds the
 * type per day keeps one source, on the active-energy ladder, so resting and
 * active energy of a day come from the same source.
 *
 * Seeded: one Berlin day with 1700 kcal from Apple Health (three slices) and
 * 1750 kcal from Garmin (one total). Read through the measurement list, the
 * day statistics behind the energy balance (and so the Coach snapshot and
 * MCP), the chart and MCP series, and the doctor report's collapse:
 *
 *   - on the default ladder each reader returns 1700, never 3450;
 *   - with Garmin first on the active-energy ladder each returns 1750, so
 *     the readers follow the ladder rather than a source-name tiebreak.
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

const { GET: listRoute } = await import("@/app/api/measurements/route");
const { readLocalDailyStats } = await import("@/lib/day/daily-stats");
const { readEnergyBalance } = await import("@/lib/nutrients/energy-balance");
const { readDailySeries } =
  await import("@/lib/measurements/daily-series-read");
const { collapseMeasurementsToCanonical } =
  await import("@/lib/doctor-report-helpers");
const { startOfLocalDayKey } = await import("@/lib/tz/local-day");
const { shiftDateKey, userDayKey } = await import("@/lib/tz/format");

const TZ = "Europe/Berlin";

/** Yesterday on the Berlin clock: a whole day, not today's partial one. */
function yesterday(): string {
  return shiftDateKey(userDayKey(new Date(), TZ), -1);
}

const GARMIN_FIRST = {
  activeEnergy: [
    "GARMIN",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "WITHINGS",
    "FITBIT",
    "GOOGLE_HEALTH",
    "OURA",
    "POLAR",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
  ],
};

async function seed(sourcePriorityJson?: unknown) {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "resting-energy",
      email: "resting-energy@example.test",
      timezone: TZ,
      ...(sourcePriorityJson ? { sourcePriorityJson } : {}),
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(Date.now() + 3_600_000) },
  });
  cookieJar.set("healthlog_session", session.id);

  const day = yesterday();
  const base = {
    userId: user.id,
    type: "BASAL_ENERGY_BURNED" as const,
    unit: "kcal",
  };
  await prisma.measurement.createMany({
    data: [
      // 08:00, 11:00 and 14:00 UTC are the same Berlin day all year.
      {
        ...base,
        value: 500,
        source: "APPLE_HEALTH",
        measuredAt: new Date(`${day}T08:00:00Z`),
        externalId: "stats:basal-a",
      },
      {
        ...base,
        value: 600,
        source: "APPLE_HEALTH",
        measuredAt: new Date(`${day}T11:00:00Z`),
        externalId: "stats:basal-b",
      },
      {
        ...base,
        value: 600,
        source: "APPLE_HEALTH",
        measuredAt: new Date(`${day}T14:00:00Z`),
        externalId: "stats:basal-c",
      },
      {
        ...base,
        value: 1750,
        source: "GARMIN",
        measuredAt: new Date(`${day}T11:00:00Z`),
        externalId: `garmin-basal-${day}`,
      },
    ],
  });
  return { userId: user.id, day, priority: sourcePriorityJson ?? null };
}

interface DayRow {
  dayKey: string;
  value: number;
  source: string;
}

async function listValue(day: string): Promise<number | undefined> {
  const res = await listRoute(
    new NextRequest(
      "http://localhost/api/measurements?type=BASAL_ENERGY_BURNED&groupBy=day&limit=10",
    ),
  );
  expect(res.status).toBe(200);
  const rows = (await res.json()).data.measurements as DayRow[];
  return rows.find((r) => r.dayKey === day)?.value;
}

async function readAll(userId: string, day: string, priority: unknown) {
  const from = startOfLocalDayKey(day, TZ);
  const to = startOfLocalDayKey(shiftDateKey(day, 1), TZ);

  const stats = await readLocalDailyStats({
    userId,
    types: ["BASAL_ENERGY_BURNED"],
    from,
    to,
    tz: TZ,
    priorityJson: priority,
  });

  const balance = await readEnergyBalance({
    userId,
    tz: TZ,
    days: 7,
    gender: null,
    heightCm: null,
    dateOfBirth: null,
    sourcePriorityJson: priority,
  });

  const series = await readDailySeries({
    userId,
    type: "BASAL_ENERGY_BURNED",
    from,
    to,
    priorityJson: priority,
    timeZone: TZ,
  });

  const raw = await getPrismaClient().measurement.findMany({
    where: { userId, type: "BASAL_ENERGY_BURNED" },
    orderBy: [{ measuredAt: "asc" }, { id: "asc" }],
  });
  const report = collapseMeasurementsToCanonical(raw, TZ, priority).reduce(
    (sum, r) => sum + r.value,
    0,
  );

  return {
    list: await listValue(day),
    dailyStats: stats.get("BASAL_ENERGY_BURNED")?.get(day),
    energyBalance: balance.days.find((d) => d.day === day)?.restingKcal,
    series: series.map((r) => r.value),
    doctorReport: report,
  };
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resting energy from Apple Health and Garmin on one day", () => {
  it("is read from one source on the default ladder, never the sum", async () => {
    const { userId, day, priority } = await seed();
    expect(await readAll(userId, day, priority)).toEqual({
      list: 1700,
      dailyStats: 1700,
      energyBalance: 1700,
      series: [1700],
      doctorReport: 1700,
    });
  });

  it("follows the active-energy ladder when Garmin leads it", async () => {
    const { userId, day, priority } = await seed(GARMIN_FIRST);
    expect(await readAll(userId, day, priority)).toEqual({
      list: 1750,
      dailyStats: 1750,
      energyBalance: 1750,
      series: [1750],
      doctorReport: 1750,
    });
  });
});
