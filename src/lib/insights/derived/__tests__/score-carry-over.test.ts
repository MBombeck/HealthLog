/**
 * A day score stays current until a newer one exists (1.50).
 *
 * The sleep score belongs to the latest scored night and readiness to its
 * latest blend; the calendar turning over at midnight is not a newer value.
 * Both stay current through the day after their own (`isScoreDayCurrent`)
 * and go stale only after that, on the profile zone's calendar.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/measurements/day-aggregates", async () => ({
  readDayAggregates: (
    await import("@/lib/measurements/__tests__/fake-day-aggregates")
  ).fakeReadDayAggregates,
}));
vi.mock("@/lib/measurements/dense-bucket-read", async () => {
  const { makeFakeDenseBucketRead } =
    await import("@/lib/measurements/__tests__/fake-dense-bucket-read");
  const { prisma } = await import("@/lib/db");
  return makeFakeDenseBucketRead((args) =>
    (prisma.measurement.findMany as (a: unknown) => never)(args),
  );
});
vi.mock("@/lib/db", () => ({
  prisma: {
    measurement: { findMany: vi.fn(), findFirst: vi.fn() },
    moodEntry: { findMany: vi.fn() },
    user: { findUnique: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/lib/rollups/measurement-coverage", () => ({
  probeRollupCoverage: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock("@/lib/rollups/measurement-read-wmy", () => ({
  readBestGranularityRollups: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: vi.fn().mockResolvedValue("UTC"),
}));

import { prisma } from "@/lib/db";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import { computeReadiness, type ReadinessValue } from "../readiness";
import { computeSleepScore, type SleepScoreValue } from "../sleep-score";

const PROFILE = { ageYears: 40, sex: "MALE" as const };
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 3_600_000;
const findMany = prisma.measurement.findMany as ReturnType<typeof vi.fn>;
const findFirst = prisma.measurement.findFirst as ReturnType<typeof vi.fn>;
const moodFindMany = prisma.moodEntry.findMany as ReturnType<typeof vi.fn>;

/** `HH:MM` on the local day `day` in `tz`, as an instant. */
function at(tz: string, day: string, hh: number, mm = 0): Date {
  return new Date(
    startOfLocalDayKey(day, tz).getTime() + hh * HOUR_MS + mm * 60_000,
  );
}

function shiftDay(day: string, by: number): string {
  return new Date(new Date(`${day}T00:00:00Z`).getTime() + by * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

/**
 * Ten local days of resting pulse and HRV at 08:00 local, the newest on
 * `lastDay`, and one seven-hour night per day stamped at its end, 06:00
 * local on the wake day, the newest waking on `lastNight`.
 */
function seed(tz: string, lastDay: string, lastNight: string, hrv = 65) {
  const vitals = (type: string, value: number) =>
    Array.from({ length: 10 }, (_, i) => ({
      value,
      measuredAt: at(tz, shiftDay(lastDay, -i), 8),
      type,
    }));
  const nights = Array.from({ length: 6 }, (_, i) => ({
    value: 420,
    measuredAt: at(tz, shiftDay(lastNight, -i), 6),
    sleepStage: "ASLEEP",
    source: "APPLE_HEALTH",
    deviceType: null,
  }));
  findMany.mockImplementation(
    async (args: {
      where: { type: unknown; measuredAt?: { lte?: Date; lt?: Date } };
    }) => {
      const type = args.where.type;
      const b = args.where.measuredAt ?? {};
      const upTo = (rows: { measuredAt: Date }[]) =>
        rows.filter(
          (r) =>
            (!b.lte || r.measuredAt <= b.lte) && (!b.lt || r.measuredAt < b.lt),
        );
      if (type === "RESTING_HEART_RATE") return upTo(vitals(type, 58));
      if (type === "HEART_RATE_VARIABILITY") return upTo(vitals(type, hrv));
      if (type === "SLEEP_DURATION") return upTo(nights);
      return [];
    },
  );
}

async function scores(now: Date, tz: string) {
  const r = await computeReadiness("u1", PROFILE, { now, tz });
  const s = await computeSleepScore("u1", PROFILE, { now, tz });
  return {
    readiness: r.status === "ok" ? (r.value as ReadinessValue) : null,
    sleep: s.status === "ok" ? (s.value as SleepScoreValue) : null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  findMany.mockResolvedValue([]);
  findFirst.mockReset();
  findFirst.mockResolvedValue(null);
  moodFindMany.mockResolvedValue([]);
});

// East of UTC, west of UTC, and UTC itself: the rule turns over at the
// profile zone's midnight.
const ZONES = [
  "Europe/Berlin",
  "Pacific/Auckland",
  "America/Los_Angeles",
  "UTC",
];

describe("day scores carry over midnight", () => {
  for (const tz of ZONES) {
    it(`shows the same values at 23:59, 00:05 and 07:00 before a new night (${tz})`, async () => {
      seed(tz, "2026-06-01", "2026-06-01");
      const evening = await scores(at(tz, "2026-06-01", 23, 59), tz);
      expect(evening.sleep?.night).toBe("2026-06-01");
      expect(evening.sleep?.fresh).toBe(true);
      expect(evening.sleep?.current).toBe(true);
      expect(evening.readiness?.fresh).toBe(true);
      expect(evening.readiness?.current).toBe(true);
      for (const [hh, mm] of [
        [0, 5],
        [7, 0],
        [13, 0],
        [23, 59],
      ] as const) {
        const later = await scores(at(tz, "2026-06-02", hh, mm), tz);
        expect(later.sleep?.night).toBe("2026-06-01");
        expect(later.sleep?.fresh).toBe(false);
        expect(later.sleep?.current).toBe(true);
        expect(later.sleep?.score).toBe(evening.sleep?.score);
        expect(later.readiness?.fresh).toBe(false);
        expect(later.readiness?.current).toBe(true);
        expect(later.readiness?.score).toBe(evening.readiness?.score);
        expect(later.readiness?.asOfDay).toBe("2026-06-01");
      }
      // No stored readiness was needed to keep the tile.
      expect(findFirst).not.toHaveBeenCalled();
    });

    it(`lets a new night and morning replace the carried values (${tz})`, async () => {
      seed(tz, "2026-06-02", "2026-06-02", 40);
      const morning = await scores(at(tz, "2026-06-02", 9), tz);
      expect(morning.sleep?.night).toBe("2026-06-02");
      expect(morning.sleep?.fresh).toBe(true);
      expect(morning.readiness?.fresh).toBe(true);
      expect(morning.readiness?.current).toBe(true);
      expect(morning.readiness?.asOfDay).toBe("2026-06-02");
    });

    it(`goes stale a whole day later with no newer value (${tz})`, async () => {
      seed(tz, "2026-06-01", "2026-06-01");
      const late = await scores(at(tz, "2026-06-03", 0, 5), tz);
      expect(late.sleep?.night).toBe("2026-06-01");
      expect(late.sleep?.current).toBe(false);
      // Nothing current is left and no stored day exists: no readiness.
      expect(late.readiness?.current ?? false).toBe(false);
    });
  }
});
