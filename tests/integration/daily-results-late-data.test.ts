/**
 * A stored daily result follows the data of its day: a workout that arrives
 * the next morning, a night that syncs after the nightly pass, a value that
 * is corrected or deleted later. Everything runs through the real write tail,
 * the real rollups and the passes the worker runs.
 */
import { PgBoss } from "pg-boss";
import { beforeEach, describe, expect, it } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";
import { loadBaselineProfile } from "@/lib/insights/derived/baseline";
import { computeReadiness } from "@/lib/insights/derived/readiness";
import {
  DAILY_RESULT_WINDOW_DAYS,
  refreshDailyResults,
} from "@/lib/insights/daily-results/refresh";
import { personDeletion } from "@/lib/sync/tombstone-repost";
import { markStrainDaysStale } from "@/lib/insights/strain-stale";
import { setGlobalBoss } from "@/lib/jobs/boss-instance";
import {
  DAILY_RESULTS_QUEUE,
  sendDailyResultsRefresh,
} from "@/lib/jobs/daily-results-queue";
import { runRecoveryScore } from "@/lib/jobs/recovery-score";
import { runStrainScore } from "@/lib/jobs/strain-score";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { shiftDateKey } from "@/lib/tz/format";

import { makeUser, makeWorkout } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const TZ = "Europe/Berlin";
/** The morning the late data arrives; its night ended on this day. */
const TODAY = "2026-06-10";
const YESTERDAY = shiftDateKey(TODAY, -1);
/** 04:55 in Berlin on a day: when the nightly passes run. */
const nightlyPass = (day: string) => new Date(`${day}T02:55:00.000Z`);

type Reading = {
  type: MeasurementType;
  value: number;
  unit: string;
  at: string;
  stage?: "ASLEEP";
};

async function arrive(userId: string, readings: Reading[]): Promise<void> {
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
function night(day: string, hrv: number, rhr: number, asleep = 450): Reading[] {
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

const owner = () =>
  makeUser({
    timezone: TZ,
    gender: "MALE",
    dateOfBirth: new Date("1986-01-01T00:00:00.000Z"),
  });

function stored(userId: string, type: MeasurementType, day: string) {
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
function hourAt(startedAt: Date, hr: number) {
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

const utc = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** Twenty ordinary nights before today. */
async function history(userId: string): Promise<void> {
  for (let i = 20; i >= 1; i -= 1) {
    await arrive(
      userId,
      night(shiftDateKey(TODAY, -i), 50 + (i % 3) * 2, 55 + (i % 2)),
    );
  }
}

/** The pass the worker runs after a write, at 09:00 today. */
const refresh = (userId: string, shouldStop?: () => boolean) =>
  refreshDailyResults(prisma, userId, {
    now: new Date(`${TODAY}T07:00:00.000Z`),
    since: new Date(Date.now() - 1_000),
    shouldStop,
  });

/** Let an hour pass: everything written so far is that much older. */
async function settle(userId: string): Promise<void> {
  const hour = "1 hour";
  await prisma.$executeRaw`UPDATE measurement_rollups SET computed_at = computed_at - ${hour}::interval WHERE user_id = ${userId}`;
  await prisma.$executeRaw`UPDATE workouts SET updated_at = updated_at - ${hour}::interval WHERE user_id = ${userId}`;
  await prisma.$executeRaw`UPDATE workout_samples SET created_at = created_at - ${hour}::interval`;
}

beforeEach(async () => {
  await truncateAllTables(prisma);
});

describe("a day whose data arrives late", () => {
  it("counts yesterday's workout that synced after the nightly pass", async () => {
    const user = await owner();
    await arrive(user.id, [
      ...night(YESTERDAY, 50, 55),
      {
        type: "ACTIVE_ENERGY_BURNED",
        value: 200,
        unit: "kcal",
        at: `${YESTERDAY}T16:00:00.000Z`,
      },
    ]);
    await runStrainScore(prisma, { now: nightlyPass(TODAY) });
    const before = await stored(user.id, "STRAIN_SCORE", YESTERDAY);
    expect(before).not.toBeNull();

    // 09:00 the next morning: the watch hands over last evening's run.
    const startedAt = new Date(`${YESTERDAY}T17:00:00.000Z`);
    await makeWorkout(user, {
      startedAt,
      endedAt: new Date(startedAt.getTime() + 3_600_000),
      durationSec: 3600,
      source: "APPLE_HEALTH",
      samples: hourAt(startedAt, 165),
    });
    await runStrainScore(prisma, {
      now: nightlyPass(shiftDateKey(TODAY, 1)),
    });

    const impulse = await prisma.strainTrimpCache.findUnique({
      where: { userId_day: { userId: user.id, day: YESTERDAY } },
    });
    expect(impulse?.dayTrimp ?? 0).toBeGreaterThan(50);
    const after = await stored(user.id, "STRAIN_SCORE", YESTERDAY);
    expect(after?.value).not.toBe(before?.value);
  });

  it("scores readiness of a night that synced after the nightly pass", async () => {
    const user = await owner();
    await history(user.id);
    await runRecoveryScore(prisma, { now: nightlyPass(TODAY) });
    // 08:00: a short night with a raised pulse and a low HRV.
    await arrive(user.id, night(TODAY, 28, 70, 240));
    await runRecoveryScore(prisma, {
      now: nightlyPass(shiftDateKey(TODAY, 1)),
    });

    const wholeDay = await computeReadiness(
      user.id,
      await loadBaselineProfile(prisma, user.id),
      { now: new Date(`${TODAY}T21:59:59.999Z`), tz: TZ, untilNow: true },
    );
    expect(wholeDay.status).toBe("ok");
    if (wholeDay.status !== "ok") return;
    // The row of a wake day is filed under the day that ended before it.
    const row = await stored(user.id, "RECOVERY_SCORE", YESTERDAY);
    expect(row?.value).toBe(wholeDay.value.score);
  });

  it("follows a deleted workout, and drops a score nothing rests on", async () => {
    const user = await owner();
    const startedAt = new Date(`${YESTERDAY}T17:00:00.000Z`);
    const workout = await makeWorkout(user, {
      startedAt,
      endedAt: new Date(startedAt.getTime() + 3_600_000),
      durationSec: 3600,
      source: "APPLE_HEALTH",
      samples: hourAt(startedAt, 165),
    });
    await arrive(user.id, night(YESTERDAY, 50, 55));
    await refresh(user.id);
    expect(await stored(user.id, "STRAIN_SCORE", YESTERDAY)).not.toBeNull();
    await settle(user.id);

    await prisma.$transaction(async (tx) => {
      await tx.workout.delete({ where: { id: workout.id } });
      await markStrainDaysStale(tx, user.id, [startedAt]);
    });
    await refresh(user.id);
    expect(await stored(user.id, "STRAIN_SCORE", YESTERDAY)).toBeNull();
    expect(await prisma.strainTrimpCache.count()).toBe(0);
  });

  it("follows a workout that moved to another day", async () => {
    const user = await owner();
    const startedAt = new Date(`${YESTERDAY}T17:00:00.000Z`);
    const workout = await makeWorkout(user, {
      startedAt,
      endedAt: new Date(startedAt.getTime() + 3_600_000),
      durationSec: 3600,
      source: "APPLE_HEALTH",
      samples: hourAt(startedAt, 165),
    });
    await arrive(user.id, [
      ...night(shiftDateKey(TODAY, -2), 50, 55),
      ...night(YESTERDAY, 50, 55),
    ]);
    await refresh(user.id);
    await settle(user.id);

    const moved = new Date(startedAt.getTime() - 86_400_000);
    await prisma.workout.update({
      where: { id: workout.id },
      data: {
        startedAt: moved,
        endedAt: new Date(moved.getTime() + 3_600_000),
      },
    });
    await refresh(user.id);
    expect(await stored(user.id, "STRAIN_SCORE", YESTERDAY)).toBeNull();
    expect(
      await stored(user.id, "STRAIN_SCORE", shiftDateKey(TODAY, -2)),
    ).not.toBeNull();
  });

  it("follows a corrected and a deleted reading", async () => {
    const user = await owner();
    await history(user.id);
    await arrive(user.id, night(TODAY, 28, 70, 240));
    await refresh(user.id);
    const first = await stored(user.id, "RECOVERY_SCORE", YESTERDAY);
    expect(first).not.toBeNull();
    await settle(user.id);
    await refresh(user.id);
    const hrv = {
      userId: user.id,
      type: "HEART_RATE_VARIABILITY" as const,
      measuredAt: new Date(`${TODAY}T02:00:00.000Z`),
    };

    await prisma.measurement.updateMany({ where: hrv, data: { value: 54 } });
    await afterMeasurementMutation(user.id, [hrv], { source: "sync" });
    await refresh(user.id);
    const corrected = await stored(user.id, "RECOVERY_SCORE", YESTERDAY);
    expect(corrected!.value).toBeGreaterThan(first!.value);
    await settle(user.id);

    await prisma.measurement.updateMany({
      where: { userId: user.id, measuredAt: { gte: utc(TODAY) } },
      data: { deletedAt: new Date() },
    });
    await afterMeasurementMutation(user.id, [hrv], { source: "sync" });
    await refresh(user.id);
    // No night, no readiness of that day.
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).toBeNull();
  });

  it("works a day out once, and leaves settled days alone", async () => {
    const user = await owner();
    await history(user.id);
    await arrive(user.id, night(TODAY, 28, 70, 240));
    const first = await refresh(user.id);
    expect(first.outcomes.stored).toBeGreaterThan(0);
    await settle(user.id);
    expect((await refresh(user.id)).outcomes).toEqual({
      stored: 0,
      unchanged: 0,
      removed: 0,
      // Yesterday has no workout and too few HRV readings; the newest day is
      // the one that is tried again.
      none: 2,
    });
  });

  it("leaves a score the person deleted deleted", async () => {
    const user = await owner();
    for (let i = 20; i >= 0; i -= 1) {
      await arrive(user.id, night(shiftDateKey(TODAY, -i), 50 + (i % 3), 55));
    }
    await refresh(user.id);
    const deleted = await prisma.measurement.updateMany({
      where: { userId: user.id, externalId: `recovery:${YESTERDAY}` },
      data: personDeletion(),
    });
    expect(deleted.count).toBe(1);
    // A second reading of the night: the day is due and scores differently.
    await arrive(user.id, [
      {
        type: "HEART_RATE_VARIABILITY",
        value: 90,
        unit: "ms",
        at: `${TODAY}T03:00:00.000Z`,
      },
    ]);
    await refresh(user.id);
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).toBeNull();
  });

  it("does not come back to a day that came out the same", async () => {
    const user = await owner();
    for (let i = 20; i >= 1; i -= 1) {
      await arrive(user.id, night(shiftDateKey(TODAY, -i), 50 + (i % 3), 55));
    }
    await refresh(user.id);
    // Stored hours before the data arrived, as after an update.
    const hours = "9 hours";
    await prisma.$executeRaw`UPDATE measurements SET stats_computed_at = stats_computed_at - ${hours}::interval WHERE source = 'COMPUTED'`;
    await settle(user.id);
    expect((await refresh(user.id)).outcomes.unchanged).toBeGreaterThan(0);
    expect((await refresh(user.id)).outcomes.unchanged).toBe(0);
  });

  it("stops at the budget and says that days are left", async () => {
    const user = await owner();
    await history(user.id);
    let days = 0;
    const result = await refresh(user.id, () => (days += 1) > 3);
    expect(result.stopped).toBe(true);
    expect((await refresh(user.id)).stopped).toBe(false);
  });

  it("reads the day in the person's own zone", async () => {
    const user = await makeUser({
      timezone: "America/New_York",
      gender: "MALE",
      dateOfBirth: new Date("1986-01-01T00:00:00.000Z"),
    });
    // 22:00 on the 8th in New York is already the 9th in UTC.
    const startedAt = new Date("2026-06-09T02:00:00.000Z");
    await makeWorkout(user, {
      startedAt,
      endedAt: new Date(startedAt.getTime() + 3_600_000),
      durationSec: 3600,
      source: "APPLE_HEALTH",
      samples: hourAt(startedAt, 165),
    });
    await arrive(user.id, [
      {
        type: "RESTING_HEART_RATE",
        value: 55,
        unit: "bpm",
        at: "2026-06-08T12:00:00.000Z",
      },
    ]);
    await refresh(user.id);
    expect(await stored(user.id, "STRAIN_SCORE", "2026-06-08")).not.toBeNull();
    expect(await stored(user.id, "STRAIN_SCORE", "2026-06-09")).toBeNull();
  });
});

describe("an account that updates", () => {
  it("works out the last weeks once, asks no model and leaves older days", async () => {
    const user = await owner();
    // Sixty stored days whose data all arrived after their nightly pass.
    for (let i = 60; i >= 0; i -= 1) {
      const day = shiftDateKey(TODAY, -i);
      await arrive(user.id, night(day, 50 + (i % 3) * 2, 55 + (i % 2)));
      const key = shiftDateKey(day, -1);
      await prisma.measurement.create({
        data: {
          userId: user.id,
          type: "RECOVERY_SCORE",
          source: "COMPUTED",
          value: 1,
          unit: "score",
          measuredAt: new Date(`${key}T12:00:00.000Z`),
          externalId: `recovery:${key}`,
          updatedAt: utc(day),
        },
      });
    }
    await runRecoveryScore(prisma, {
      now: nightlyPass(shiftDateKey(TODAY, 1)),
    });
    const corrected = await prisma.measurement.count({
      where: {
        userId: user.id,
        type: "RECOVERY_SCORE",
        deletedAt: null,
        value: { not: 1 },
      },
    });
    expect(corrected).toBeGreaterThan(35);
    expect(corrected).toBeLessThanOrEqual(DAILY_RESULT_WINDOW_DAYS + 1);
    const last = await stored(user.id, "RECOVERY_SCORE", YESTERDAY);
    expect(last?.value).toBeGreaterThan(1);
    // A row beyond the window reads as it always did.
    const old = await stored(
      user.id,
      "RECOVERY_SCORE",
      shiftDateKey(TODAY, -55),
    );
    expect(old?.value).toBe(1);
  });
});

describe("the refresh a write asks for", () => {
  it("answers many writes of one person with one waiting job", async () => {
    const boss = new PgBoss({ connectionString: process.env.DATABASE_URL });
    await boss.start();
    setGlobalBoss(boss);
    try {
      await boss.createQueue(DAILY_RESULTS_QUEUE, { policy: "short" });
      const payload = { userId: "u1", since: new Date().toISOString() };
      const sent = [
        await sendDailyResultsRefresh(payload),
        await sendDailyResultsRefresh(payload),
        await sendDailyResultsRefresh({ ...payload, userId: "u2" }),
      ];
      expect(sent).toEqual(["sent", "sent", "sent"]);
      const jobs = await prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pgboss.job
         WHERE name = ${DAILY_RESULTS_QUEUE}`;
      expect(jobs[0].n).toBe(2);
    } finally {
      setGlobalBoss(null);
      await boss.stop({ graceful: false });
    }
  });
});
