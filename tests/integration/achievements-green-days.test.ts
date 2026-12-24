/**
 * The blood-pressure and pulse badges count their green days by the shared
 * rules, against a real Postgres: a blood-pressure day is in target by
 * `isBpReadingInTarget`, a pulse day is its resting heart rate in the resting
 * band, a resting row from a file import earns nothing, and a badge stored
 * under the old rule stays earned.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { __resetAllCachesForTests } from "@/lib/cache/server-cache";
import { buildAchievementsResult } from "@/lib/gamification/achievements-result";
import type { ModuleKey } from "@/lib/modules/registry";
import { invalidateUserTimezone } from "@/lib/tz/resolver";

import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const USER = "green-days";
const TZ = "UTC";
const DAY = 86_400_000;
const MODULES = {} as Record<ModuleKey, boolean>;

function daysAgo(n: number, hourUtc = 9): Date {
  const d = new Date(Date.now() - n * DAY);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d;
}

function reading(
  type:
    | "BLOOD_PRESSURE_SYS"
    | "BLOOD_PRESSURE_DIA"
    | "PULSE"
    | "RESTING_HEART_RATE",
  value: number,
  at: Date,
  source: "MANUAL" | "APPLE_HEALTH" | "IMPORT" = "MANUAL",
) {
  return {
    userId: USER,
    type,
    value,
    unit: type === "PULSE" || type === "RESTING_HEART_RATE" ? "bpm" : "mmHg",
    source,
    measuredAt: at,
  };
}

async function build() {
  __resetAllCachesForTests();
  const user = await prisma.user.findUniqueOrThrow({ where: { id: USER } });
  return buildAchievementsResult(
    user as Parameters<typeof buildAchievementsResult>[0],
    MODULES,
  );
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: {
      id: USER,
      username: USER,
      timezone: TZ,
      dateOfBirth: new Date("1985-05-05T00:00:00.000Z"),
      createdAt: new Date("2026-03-01T00:00:00.000Z"),
    },
  });
  invalidateUserTimezone(USER);
});

describe("green-day badges", () => {
  it("count a blood-pressure day by bp-in-target", async () => {
    await prisma.measurement.createMany({
      data: [
        // 118/74, 86/55 (hypotensive), 118/74: the fixed band called all
        // three normal, the in-target rule breaks the run in the middle.
        reading("BLOOD_PRESSURE_SYS", 118, daysAgo(3)),
        reading("BLOOD_PRESSURE_DIA", 74, daysAgo(3)),
        reading("BLOOD_PRESSURE_SYS", 86, daysAgo(2)),
        reading("BLOOD_PRESSURE_DIA", 55, daysAgo(2)),
        reading("BLOOD_PRESSURE_SYS", 118, daysAgo(1)),
        reading("BLOOD_PRESSURE_DIA", 74, daysAgo(1)),
      ],
    });
    expect((await build()).metrics.bpGreenStreak).toBe(1);
  });

  it("count a pulse day by its resting heart rate, not the mean of a workout", async () => {
    const rows = [];
    for (const n of [3, 2, 1]) {
      for (let h = 0; h < 6; h += 1) {
        rows.push(reading("PULSE", 120, daysAgo(n, 8 + h), "APPLE_HEALTH"));
      }
      rows.push(
        reading("RESTING_HEART_RATE", 68, daysAgo(n, 6), "APPLE_HEALTH"),
      );
    }
    // A resting row from a file import, on a day with nothing recorded.
    rows.push(reading("RESTING_HEART_RATE", 68, daysAgo(4, 6), "IMPORT"));
    await prisma.measurement.createMany({ data: rows });
    expect((await build()).metrics.pulseGreenStreak).toBe(3);
  });

  it("keep a stored badge the new rule would not award", async () => {
    await prisma.userAchievement.create({
      data: {
        userId: USER,
        achievementId: "pulse-green-7",
        unlockedAt: new Date("2026-04-01T12:00:00.000Z"),
      },
    });
    const badge = (await build()).achievements.find(
      (a) => a.id === "pulse-green-7",
    );
    expect(badge?.unlocked).toBe(true);
    expect(badge?.completedAt).toBe("2026-04-01T12:00:00.000Z");
  });
});
