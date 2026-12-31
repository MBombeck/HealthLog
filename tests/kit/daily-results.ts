/** A person whose stored daily results follow their data: readings, nights, runs. */
import type { MeasurementType } from "@/generated/prisma/client";
import { refreshDailyResults } from "@/lib/insights/daily-results/refresh";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { shiftDateKey } from "@/lib/tz/format";

import { getPrismaClient } from "../integration/setup";
import { makeUser, makeWorkout } from "./factories";

const prisma = getPrismaClient();
export const TZ = "Europe/Berlin";
/** The morning the late data arrives; its night ended on this day. */
export const TODAY = "2026-06-10";
export const YESTERDAY = shiftDateKey(TODAY, -1);
/** 04:55 in Berlin on a day: when the nightly passes run. */
export const nightlyPass = (day: string) => new Date(`${day}T02:55:00.000Z`);

export type Reading = {
  type: MeasurementType;
  value: number;
  unit: string;
  at: string;
  stage?: "ASLEEP";
};

export async function arrive(
  userId: string,
  readings: Reading[],
): Promise<void> {
  const rows = readings.map((r) => ({
    userId,
    type: r.type,
    value: r.value,
    unit: r.unit,
    source: "APPLE_HEALTH" as const,
    measuredAt: new Date(r.at),
    sleepStage: r.stage ?? null,
  }));
  await prisma.measurement.createMany({ data: rows });
  await afterMeasurementMutation(userId, rows, { source: "sync" });
}

/** The night that ended on `day`, and the vitals the watch took in it. */
export function night(
  day: string,
  hrv: number,
  rhr: number,
  asleep = 450,
): Reading[] {
  return [
    {
      type: "SLEEP_DURATION",
      value: asleep,
      unit: "min",
      at: `${day}T05:00:00.000Z`,
      stage: "ASLEEP",
    },
    {
      type: "HEART_RATE_VARIABILITY",
      value: hrv,
      unit: "ms",
      at: `${day}T02:00:00.000Z`,
    },
    {
      type: "RESTING_HEART_RATE",
      value: rhr,
      unit: "bpm",
      at: `${day}T05:10:00.000Z`,
    },
  ];
}

export const owner = (timezone = TZ) =>
  makeUser({
    timezone,
    gender: "MALE",
    dateOfBirth: new Date("1986-01-01T00:00:00.000Z"),
  });

export function stored(userId: string, type: MeasurementType, day: string) {
  return prisma.measurement.findFirst({
    where: {
      userId,
      type,
      source: "COMPUTED",
      deletedAt: null,
      externalId: { endsWith: `:${day}` },
    },
    select: { value: true },
  });
}

/** An hour at a steady heart rate, one sample a minute. */
export function hourAt(startedAt: Date, hr: number) {
  return {
    create: {
      sampleCount: 61,
      samples: Array.from({ length: 61 }, (_, i) => ({
        t: new Date(startedAt.getTime() + i * 60_000).toISOString(),
        hr,
      })),
    },
  };
}

/** Ordinary nights before today, twenty unless told otherwise. */
export async function history(userId: string, nights = 20): Promise<void> {
  for (let i = nights; i >= 1; i -= 1) {
    await arrive(
      userId,
      night(shiftDateKey(TODAY, -i), 50 + (i % 3) * 2, 55 + (i % 2)),
    );
  }
}

/** The pass the worker runs after a write, at 09:00 today. */
export const refresh = (userId: string, shouldStop?: () => boolean) =>
  refreshDailyResults(prisma, userId, {
    now: new Date(`${TODAY}T07:00:00.000Z`),
    since: new Date(Date.now() - 1_000),
    shouldStop,
  });

/** Let an hour pass: everything written so far is that much older. */
export async function settle(userId: string): Promise<void> {
  const hour = "1 hour";
  await prisma.$executeRaw`UPDATE measurement_rollups SET computed_at = computed_at - ${hour}::interval WHERE user_id = ${userId}`;
  await prisma.$executeRaw`UPDATE workouts SET updated_at = updated_at - ${hour}::interval WHERE user_id = ${userId}`;
  await prisma.$executeRaw`UPDATE workout_samples SET created_at = created_at - ${hour}::interval`;
}

/** An hour's run at a steady heart rate, with its series. */
export function run(user: { id: string }, at: string, hr = 165) {
  const startedAt = new Date(at);
  return makeWorkout(user, {
    startedAt,
    endedAt: new Date(startedAt.getTime() + 3_600_000),
    durationSec: 3600,
    source: "APPLE_HEALTH",
    samples: hourAt(startedAt, hr),
  });
}

/** The days that hold a training impulse, with it. */
export async function impulses(userId: string): Promise<[string, number][]> {
  const rows = await prisma.strainTrimpCache.findMany({
    where: { userId, dayTrimp: { gt: 0 } },
    orderBy: { day: "asc" },
  });
  return rows.map((row) => [row.day, Math.round(row.dayTrimp)]);
}
