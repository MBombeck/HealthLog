/**
 * The activity calendar's reader against a real Postgres.
 *
 *   - steps resolve to the source the person's ladder picks per day, so a day
 *     two devices counted shows one device's total, never the sum;
 *   - the day is the person's local day: a reading at 23:30 Berlin time lands
 *     on that day, not on the UTC day after;
 *   - a workout two devices recorded counts once, its minutes once;
 *   - the window is exact: nothing before `fromKey` or after `toKey`.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { readActivityDays } from "@/lib/activity/calendar-read";
import { readActivityDays as readScoreActivityDays } from "@/lib/analytics/score/activity-read";
import { exerciseMinutesOfDay } from "@/lib/analytics/score/device-exercise-minutes";
import { invalidateUserTimezone } from "@/lib/tz/resolver";
import { userDayKey } from "@/lib/tz/format";

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
const USER = "activity-reader";
const DAY = 86_400_000;
const NOW = new Date();

function daysAgo(n: number, hourUtc = 10): Date {
  const d = new Date(NOW.getTime() - n * DAY);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d;
}

beforeAll(async () => {
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: {
      id: USER,
      username: USER,
      timezone: TZ,
      sourcePriorityJson: {
        metricPriority: { steps: ["FITBIT", "APPLE_HEALTH"] },
      },
    },
  });
  invalidateUserTimezone(USER);

  await prisma.measurement.createMany({
    data: [
      // Day 3: both devices; the ladder picks Fitbit's 8 000.
      {
        userId: USER,
        type: "ACTIVITY_STEPS",
        value: 9500,
        unit: "steps",
        source: "APPLE_HEALTH",
        measuredAt: daysAgo(3),
      },
      {
        userId: USER,
        type: "ACTIVITY_STEPS",
        value: 8000,
        unit: "steps",
        source: "FITBIT",
        measuredAt: daysAgo(3),
      },
      // Day 2: Apple only, two slices that add up.
      {
        userId: USER,
        type: "ACTIVITY_STEPS",
        value: 3000,
        unit: "steps",
        source: "APPLE_HEALTH",
        measuredAt: daysAgo(2, 8),
      },
      {
        userId: USER,
        type: "ACTIVITY_STEPS",
        value: 4000,
        unit: "steps",
        source: "APPLE_HEALTH",
        measuredAt: daysAgo(2, 15),
      },
      // 21:30 UTC is 23:30 in Berlin (summer) or 22:30 (winter): still day 5 locally.
      {
        userId: USER,
        type: "ACTIVITY_STEPS",
        value: 1200,
        unit: "steps",
        source: "APPLE_HEALTH",
        measuredAt: daysAgo(5, 21),
      },
      {
        userId: USER,
        type: "EXERCISE_MINUTES",
        value: 25,
        unit: "min",
        source: "APPLE_HEALTH",
        measuredAt: daysAgo(3, 9),
      },
      {
        userId: USER,
        type: "EXERCISE_MINUTES",
        value: 15,
        unit: "min",
        source: "APPLE_HEALTH",
        measuredAt: daysAgo(3, 17),
      },
      // Outside the window asked for below.
      {
        userId: USER,
        type: "ACTIVITY_STEPS",
        value: 777,
        unit: "steps",
        source: "APPLE_HEALTH",
        measuredAt: daysAgo(40),
      },
    ],
  });

  const start = daysAgo(3, 7);
  await prisma.workout.createMany({
    data: [
      {
        userId: USER,
        sportType: "running",
        startedAt: start,
        endedAt: new Date(start.getTime() + 40 * 60_000),
        durationSec: 2400,
        source: "APPLE_HEALTH",
        externalId: "hk-1",
      },
      {
        userId: USER,
        sportType: "running",
        startedAt: new Date(start.getTime() + 30_000),
        endedAt: new Date(start.getTime() + 40 * 60_000),
        durationSec: 2370,
        source: "FITBIT",
        externalId: "fb-1",
      },
    ],
  });
});

describe("readActivityDays", () => {
  it("follows the ladder, the local day and the workout collapse", async () => {
    const fromKey = userDayKey(daysAgo(10), TZ);
    const toKey = userDayKey(NOW, TZ);
    const { days } = await readActivityDays({
      userId: USER,
      tz: TZ,
      fromKey,
      toKey,
      includeWorkouts: true,
    });
    const by = new Map(days.map((d) => [d.date, d]));

    const d3 = by.get(userDayKey(daysAgo(3), TZ));
    expect(d3?.steps).toBe(8000);
    expect(d3?.exerciseMinutes).toBe(40);
    expect(d3?.workoutCount).toBe(1);
    expect(d3?.workoutsBySport).toEqual({ running: 1 });
    expect(d3?.workoutMinutes).toBe(40);

    expect(by.get(userDayKey(daysAgo(2), TZ))?.steps).toBe(7000);
    expect(by.get(userDayKey(daysAgo(5, 21), TZ))?.steps).toBe(1200);
    expect(days.every((d) => d.date >= fromKey && d.date <= toKey)).toBe(true);
    expect(days.some((d) => d.steps === 777)).toBe(false);
  });

  it("counts minutes on the day of the place they were taken in", async () => {
    const traveller = "activity-reader-traveller";
    await prisma.user.create({
      data: { id: traveller, username: traveller, timezone: TZ },
    });
    invalidateUserTimezone(traveller);
    await prisma.measurement.createMany({
      data: [
        // 21:00 on the 9th in New York, 03:00 on the 10th at home.
        { value: 25, measuredAt: new Date("2026-06-10T01:00:00.000Z") },
        { value: 15, measuredAt: new Date("2026-06-09T16:00:00.000Z") },
        { value: 7, measuredAt: new Date("2026-06-10T16:00:00.000Z") },
      ].map((row) => ({
        ...row,
        userId: traveller,
        type: "EXERCISE_MINUTES" as const,
        unit: "min",
        source: "APPLE_HEALTH" as const,
        timeZone: "America/New_York",
      })),
    });
    const minutes = async (fromKey: string, toKey: string) =>
      (
        await readActivityDays({
          userId: traveller,
          tz: TZ,
          fromKey,
          toKey,
          includeWorkouts: false,
        })
      ).days
        .filter((d) => d.exerciseMinutes)
        .map((d) => [d.date, d.exerciseMinutes]);
    expect(await minutes("2026-06-07", "2026-06-12")).toEqual([
      ["2026-06-09", 40],
      ["2026-06-10", 7],
    ]);
    // The evening lies after the 9th has ended at home and is still its.
    expect(await minutes("2026-06-09", "2026-06-09")).toEqual([
      ["2026-06-09", 40],
    ]);
  });

  it("counts a Garmin day's moderate and vigorous minutes, as the activity score does", async () => {
    const garmin = "activity-reader-garmin";
    await prisma.user.create({
      data: { id: garmin, username: garmin, timezone: TZ },
    });
    invalidateUserTimezone(garmin);
    await prisma.measurement.createMany({
      data: [
        {
          userId: garmin,
          type: "MODERATE_ACTIVITY_MINUTES",
          value: 30,
          unit: "minutes",
          source: "GARMIN",
          measuredAt: daysAgo(2),
        },
        {
          userId: garmin,
          type: "VIGOROUS_ACTIVITY_MINUTES",
          value: 20,
          unit: "minutes",
          source: "GARMIN",
          measuredAt: daysAgo(2),
        },
      ],
    });
    const day = userDayKey(daysAgo(2), TZ);
    const { days } = await readActivityDays({
      userId: garmin,
      tz: TZ,
      fromKey: userDayKey(daysAgo(10), TZ),
      toKey: userDayKey(NOW, TZ),
      includeWorkouts: false,
    });
    const calendar = days.find((d) => d.date === day)?.exerciseMinutes;
    expect(calendar).toBe(50);

    const score = await readScoreActivityDays({
      db: prisma,
      userId: garmin,
      priority: null,
      timezone: TZ,
      asOf: NOW,
      workouts: false,
    });
    const scored = score.exercise?.devices.find((d) => d.day === day);
    expect(scored && exerciseMinutesOfDay(scored)).toBe(calendar);
  });
});
