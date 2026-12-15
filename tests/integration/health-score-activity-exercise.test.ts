/**
 * 1.51 — the activity pillar's exercise part through Postgres: steps, device
 * exercise minutes and workouts read by the real score reader, the workouts
 * module gating only the workouts, and an account with no training source
 * scored exactly as before.
 */
import { beforeEach, describe, expect, it } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

import { computeUserHealthScore } from "@/lib/analytics/score/reader";
import type { PillarValue } from "@/lib/analytics/score/types";
import { getPrismaClient, truncateAllTables } from "./setup";

const NOW = new Date("2026-08-01T12:00:00.000Z");
const TZ = "Europe/Berlin";
const DAY = 86_400_000;

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

async function seedUser(username: string) {
  return getPrismaClient().user.create({
    data: {
      username,
      email: `${username}@example.test`,
      role: "USER",
      heightCm: 178,
      dateOfBirth: new Date("1985-07-09"),
      timezone: TZ,
    },
  });
}

/** Steps at local noon on each of the 28 window days (2026-07-04..31). */
async function seedSteps(userId: string, perDay: number) {
  await getPrismaClient().measurement.createMany({
    data: Array.from({ length: 28 }, (_, i) => ({
      userId,
      type: "ACTIVITY_STEPS" as const,
      value: perDay,
      unit: "count",
      source: "APPLE_HEALTH" as const,
      measuredAt: new Date(NOW.getTime() - (i + 1) * DAY),
    })),
  });
}

/** Three 45-minute swims a week across the window, at 10:00 local. */
async function seedSwims(
  userId: string,
  source: "APPLE_HEALTH" | "STRAVA" = "APPLE_HEALTH",
) {
  const data = [];
  for (let i = 1; i <= 28; i += 1) {
    if (i % 7 !== 1 && i % 7 !== 3 && i % 7 !== 5) continue;
    const startedAt = new Date(
      Date.UTC(2026, 7, 1 - i, 8, source === "STRAVA" ? 1 : 0),
    );
    data.push({
      userId,
      sportType: "swimming",
      startedAt,
      endedAt: new Date(startedAt.getTime() + 45 * 60_000),
      durationSec: 45 * 60,
      source,
    });
  }
  await getPrismaClient().workout.createMany({ data });
}

async function activity(
  userId: string,
  modules: { workouts?: boolean } = {},
): Promise<PillarValue> {
  const report = await computeUserHealthScore({
    prisma: getPrismaClient(),
    userId,
    now: NOW,
    profile: {
      dateOfBirth: new Date("1985-07-09"),
      heightCm: 178,
      timezone: TZ,
      sourcePriorityJson: null,
      thresholdsJson: null,
      glucoseUnit: "mg/dL",
    },
    modules: {
      glucose: true,
      labs: true,
      sleep: true,
      mentalHealth: true,
      ...modules,
    },
    healthScoreConfigJson: null,
    bpTargets: null,
    bpEnvelope: null,
  });
  const pillar = report.pillars.find((p) => p.id === "ACTIVITY")!;
  if (pillar.result.status !== "ok") {
    throw new Error(`ACTIVITY ${pillar.result.status}`);
  }
  return pillar.result.value;
}

describe("activity pillar: exercise part through the reader", () => {
  it("scores an account with no training source as before", async () => {
    const user = await seedUser("act-steps");
    await seedSteps(user.id, 4_000);

    const value = await activity(user.id);
    expect(value.score).toBe(40);
    expect(value.deltaIdentity).toBe("ACTIVITY_STEPS");
    expect(value.observed).toMatchObject({ value: 4_000, unit: "steps/day" });
    expect(value.reference).toMatchObject({
      high: 10_000,
      source: "Paluch 2022",
    });
    expect(value.activityParts?.exercise).toBeNull();
  });

  it("lifts a swimmer by the exercise part", async () => {
    const user = await seedUser("act-swim");
    await seedSteps(user.id, 4_000);
    await seedSwims(user.id);

    const value = await activity(user.id);
    // Twelve 45-minute swims, the first on the window's third day: 540
    // minutes over the 26 days the record covers, 145 a week.
    expect(value.score).toBe(73);
    expect(value.deltaIdentity).toBe("ACTIVITY_STEPS_EXERCISE");
    expect(value.activityParts).toMatchObject({
      decidedBy: "exercise",
      steps: { score: 40 },
      exercise: { aerobicScore: 97, moderateMinPerWeek: 145 },
    });
  });

  it("counts a swim two sources recorded once", async () => {
    const user = await seedUser("act-twice");
    await seedSteps(user.id, 4_000);
    await seedSwims(user.id, "APPLE_HEALTH");
    await seedSwims(user.id, "STRAVA");

    const value = await activity(user.id);
    expect(value.activityParts?.exercise?.moderateMinPerWeek).toBe(145);
    expect(value.score).toBe(73);
  });

  it("leaves the workouts out while the workouts module is off", async () => {
    const user = await seedUser("act-off");
    await seedSteps(user.id, 4_000);
    await seedSwims(user.id);

    const value = await activity(user.id, { workouts: false });
    expect(value.score).toBe(40);
    expect(value.deltaIdentity).toBe("ACTIVITY_STEPS");
  });

  it("reads the device's exercise minutes by the steps ladder, never both sources", async () => {
    const user = await seedUser("act-device");
    await seedSteps(user.id, 4_000);
    const rows = [];
    for (let i = 1; i <= 28; i += 1) {
      const measuredAt = new Date(NOW.getTime() - i * DAY);
      rows.push(
        {
          userId: user.id,
          type: "EXERCISE_MINUTES" as const,
          value: 20,
          unit: "min",
          source: "APPLE_HEALTH" as const,
          measuredAt,
        },
        {
          userId: user.id,
          type: "MODERATE_ACTIVITY_MINUTES" as const,
          value: 60,
          unit: "min",
          source: "GARMIN" as const,
          measuredAt,
        },
      );
    }
    await getPrismaClient().measurement.createMany({ data: rows });

    const value = await activity(user.id);
    // Apple ranks first on the default steps ladder: 20 a day, 140 a week.
    expect(value.activityParts?.exercise?.moderateMinPerWeek).toBe(140);
    // 0.75 × 93 is 70, above the 40 the steps give and under their cap of 90.
    expect(value.activityParts?.exercise?.score).toBe(70);
    expect(value.score).toBe(70);
  });
});
