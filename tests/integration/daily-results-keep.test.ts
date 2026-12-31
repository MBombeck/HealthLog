/**
 * What a recompute may not do to a stored daily result: take it back or
 * lower it because something it once rested on is not there any more, lose a
 * workout whose day moved, or stop at a day that fails.
 */
import { PgBoss, type Job } from "pg-boss";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PrismaClient } from "@/generated/prisma/client";
import { afterIdentityFieldsChanged } from "@/lib/auth/identity-change";
import { applyProfileUpdate } from "@/lib/auth/profile-update";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import { refreshDailyResults } from "@/lib/insights/daily-results/refresh";
import { markStrainDaysStale } from "@/lib/insights/strain-stale";
import { setGlobalBoss } from "@/lib/jobs/boss-instance";
import {
  DAILY_RESULTS_QUEUE,
  noteDailyResultInputs,
} from "@/lib/jobs/daily-results-queue";
import { handleDataBackup } from "@/lib/jobs/reminder/backup-handlers";
import { runStrainScore } from "@/lib/jobs/strain-score";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { personDeletion } from "@/lib/sync/tombstone-repost";
import { shiftDateKey } from "@/lib/tz/format";
import { invalidateUserTimezone } from "@/lib/tz/resolver";
import { deleteWorkout } from "@/lib/workouts/delete-workout";

import {
  arrive,
  history,
  impulses,
  night,
  nightlyPass,
  owner,
  refresh,
  run,
  settle,
  stored,
  TODAY,
  YESTERDAY,
  type Reading,
} from "../kit/daily-results";
import { makeWorkout } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const EARLIER = shiftDateKey(TODAY, -3);

beforeEach(async () => {
  vi.restoreAllMocks();
  await truncateAllTables(prisma);
});

const energy = (day: string, value = 300): Reading => ({
  type: "ACTIVE_ENERGY_BURNED",
  value,
  unit: "kcal",
  at: `${day}T10:00:00.000Z`,
});
const pulse = (day: string): Reading => ({
  type: "RESTING_HEART_RATE",
  value: 55,
  unit: "bpm",
  at: `${day}T12:00:00.000Z`,
});

/**
 * Back up the person's record the way the nightly job does, and restore it.
 * Unless told otherwise the heart-rate series are gone afterwards, as from a
 * backup that did not hold them.
 */
async function backUpAndRestore(
  userId: string,
  withSeries = false,
): Promise<void> {
  await handleDataBackup([
    { id: "job", name: "data-backup", data: null } as Job<null>,
  ]);
  const backup = await prisma.dataBackup.findFirstOrThrow({
    where: { userId },
    select: STORED_BACKUP_SELECT,
  });
  await restoreBackup({
    backup,
    actorUserId: userId,
    ipAddress: null,
    restoreInstanceSettings: false,
  });
  if (!withSeries) await prisma.workoutSamples.deleteMany();
}

/** Two trained days, one of them with active energy as well. */
async function trained() {
  const user = await owner();
  await arrive(user.id, night(EARLIER, 50, 55));
  await arrive(user.id, [...night(YESTERDAY, 50, 55), energy(YESTERDAY)]);
  await run(user, `${EARLIER}T17:00:00.000Z`);
  await run(user, `${YESTERDAY}T17:00:00.000Z`);
  await refresh(user.id);
  return user;
}

const strains = async (userId: string) =>
  Promise.all(
    [EARLIER, YESTERDAY].map(
      async (day) => (await stored(userId, "STRAIN_SCORE", day))?.value ?? null,
    ),
  );

/** The night's catch-up looks a day and a half back. */
const catchUp = (userId: string) =>
  refreshDailyResults(prisma, userId, {
    now: new Date(`${TODAY}T07:00:00.000Z`),
    since: new Date(Date.now() - 1.5 * 86_400_000),
  });

describe("an input that is gone without anyone having deleted it", () => {
  it.each([
    ["on the same server", false],
    ["on a new server", true],
  ])(
    "keeps the strain after a restore without the heart-rate series: %s",
    async (_name, newServer) => {
      const user = await trained();
      const before = await strains(user.id);
      expect(before.every((value) => value !== null && value > 50)).toBe(true);

      await backUpAndRestore(user.id);
      expect(await prisma.workoutSamples.count()).toBe(0);
      if (newServer) await prisma.strainTrimpCache.deleteMany();
      const load = await impulses(user.id);
      await catchUp(user.id);
      await catchUp(user.id);
      await runStrainScore(prisma, {
        now: nightlyPass(shiftDateKey(TODAY, 1)),
      });
      expect(await strains(user.id)).toEqual(before);
      expect(await impulses(user.id)).toEqual(load);
    },
  );

  it("finds the same impulse again on a new server when the series came along", async () => {
    const user = await trained();
    const before = await strains(user.id);
    const load = await impulses(user.id);
    await backUpAndRestore(user.id, true);
    expect(await prisma.workoutSamples.count()).toBe(2);
    await prisma.strainTrimpCache.deleteMany();
    await catchUp(user.id);
    await catchUp(user.id);
    expect(await strains(user.id)).toEqual(before);
    expect(await impulses(user.id)).toEqual(load);
  });

  it("keeps the readiness on a new server, where the training load is gone", async () => {
    const user = await owner();
    await history(user.id, 40);
    await arrive(user.id, night(TODAY, 48, 57));
    for (let i = 40; i >= 1; i -= 1) {
      await arrive(user.id, [energy(shiftDateKey(TODAY, -i))]);
      // An easy fortnight and a hard week: a load that weighs on the score.
      await run(
        user,
        `${shiftDateKey(TODAY, -i)}T17:00:00.000Z`,
        i > 7 ? 90 : 175,
      );
    }
    await refresh(user.id);
    const scores = () =>
      prisma.measurement.findMany({
        where: { userId: user.id, type: "RECOVERY_SCORE", deletedAt: null },
        orderBy: { measuredAt: "asc" },
        select: { externalId: true, value: true },
      });
    const before = await scores();
    expect(before.length).toBeGreaterThan(5);
    // The readings lie further back than the scores, as they do on any night.
    await prisma.$executeRaw`UPDATE measurements SET created_at = created_at - interval '1 hour', updated_at = updated_at - interval '1 hour'`;

    await backUpAndRestore(user.id);
    await prisma.strainTrimpCache.deleteMany();
    await catchUp(user.id);
    await catchUp(user.id);
    expect(await scores()).toEqual(before);

    // A night that is new still counts.
    await arrive(user.id, [
      {
        type: "HEART_RATE_VARIABILITY",
        value: 15,
        unit: "ms",
        at: `${TODAY}T03:00:00.000Z`,
      },
    ]);
    await refresh(user.id);
    expect((await scores()).at(-1)).not.toEqual(before.at(-1));
  });

  it("still follows a workout the person deletes after the restore", async () => {
    const user = await trained();
    await backUpAndRestore(user.id);
    await catchUp(user.id);
    const workout = await prisma.workout.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { startedAt: "asc" },
    });
    await prisma.workout.delete({ where: { id: workout.id } });
    await markStrainDaysStale(prisma, user.id, [workout.startedAt]);
    await refresh(user.id);
    expect((await strains(user.id))[0]).toBeNull();
  });

  /** Delete the workout that started at `at`, the way the app does. */
  async function remove(userId: string, at: string): Promise<void> {
    const { id } = await prisma.workout.findFirstOrThrow({
      where: { userId, startedAt: new Date(at) },
    });
    await deleteWorkout({ userId, id, ipAddress: null });
  }

  it.each([false, true])(
    "takes out only the day of a deleted workout (after a restore: %s)",
    async (restored) => {
      const user = await owner();
      const days = ["2026-06-05", "2026-06-06", "2026-06-07"];
      for (const day of days) {
        await arrive(user.id, night(day, 50, 55));
        await run(user, `${day}T15:00:00.000Z`);
      }
      await refresh(user.id);
      const load = await impulses(user.id);
      expect(load.map(([day]) => day)).toEqual(days);
      if (restored) {
        await backUpAndRestore(user.id);
        await catchUp(user.id);
      }
      await remove(user.id, "2026-06-06T15:00:00.000Z");
      // A profile saved before the pass ran does not cover the deletion up.
      await inJune(() =>
        afterIdentityFieldsChanged(user.id, {
          anthropometrics: true,
          timezone: false,
        }),
      );
      await refresh(user.id);
      expect(await impulses(user.id)).toEqual([load[0], load[2]]);
      expect(await stored(user.id, "STRAIN_SCORE", days[1])).toBeNull();
      expect(await stored(user.id, "STRAIN_SCORE", days[0])).not.toBeNull();
      expect(await stored(user.id, "STRAIN_SCORE", days[2])).not.toBeNull();
    },
  );

  it("does not empty a day whose other workout lost its series", async () => {
    const user = await owner();
    await arrive(user.id, night(YESTERDAY, 50, 55));
    await run(user, `${YESTERDAY}T08:00:00.000Z`);
    await run(user, `${YESTERDAY}T17:00:00.000Z`);
    await prisma.workout.updateMany({ data: { avgHeartRate: 165 } });
    await refresh(user.id);
    const load = await impulses(user.id);
    await backUpAndRestore(user.id);
    await catchUp(user.id);
    await remove(user.id, `${YESTERDAY}T08:00:00.000Z`);
    await refresh(user.id);
    expect(await impulses(user.id)).toEqual(load);
    expect(await stored(user.id, "STRAIN_SCORE", YESTERDAY)).not.toBeNull();
  });

  it("follows an effort the person corrects down, series or not", async () => {
    const user = await owner();
    await arrive(user.id, night(YESTERDAY, 50, 55));
    const workout = await run(user, `${YESTERDAY}T17:00:00.000Z`);
    await prisma.workoutSamples.deleteMany();
    const effort: Reading = {
      type: "WORKOUT_EFFORT_SCORE",
      value: 8,
      unit: "score",
      at: workout.startedAt.toISOString(),
    };
    await arrive(user.id, [effort]);
    await refresh(user.id);
    const [[, high]] = await impulses(user.id);
    await settle(user.id);
    const row = { userId: user.id, type: effort.type };
    await prisma.measurement.updateMany({ where: row, data: { value: 4 } });
    await afterMeasurementMutation(
      user.id,
      [{ type: effort.type, measuredAt: workout.startedAt }],
      { source: "sync" },
    );
    await refresh(user.id);
    expect((await impulses(user.id))[0][1]).toBeLessThan(high);
  });

  it("keeps a readiness whose night vanished, and drops one whose night was deleted", async () => {
    const user = await owner();
    await history(user.id);
    await arrive(user.id, night(TODAY, 28, 70, 240));
    await refresh(user.id);
    const first = await stored(user.id, "RECOVERY_SCORE", YESTERDAY);
    expect(first).not.toBeNull();
    await settle(user.id);

    const [sleep, ...rest] = await prisma.measurement.findMany({
      where: {
        userId: user.id,
        source: "APPLE_HEALTH",
        measuredAt: { gte: new Date(`${TODAY}T00:00:00.000Z`) },
      },
      orderBy: { measuredAt: "desc" },
    });
    await prisma.measurement.deleteMany({
      where: { id: { in: rest.map((r) => r.id) } },
    });
    await afterMeasurementMutation(user.id, [sleep, ...rest], {
      source: "sync",
    });
    await prisma.measurement.delete({ where: { id: sleep.id } });
    await refresh(user.id);
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).toEqual(first);

    await arrive(user.id, night(TODAY, 40, 60));
    await refresh(user.id);
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).not.toBeNull();
    await prisma.measurement.updateMany({
      where: {
        userId: user.id,
        source: "APPLE_HEALTH",
        measuredAt: { gte: new Date(`${TODAY}T00:00:00.000Z`) },
      },
      data: { deletedAt: new Date() },
    });
    await afterMeasurementMutation(user.id, [sleep, ...rest], {
      source: "sync",
    });
    await refresh(user.id);
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).toBeNull();

    // A new night brings the day back.
    await arrive(
      user.id,
      night(TODAY, 40, 60).map((r) => ({
        ...r,
        at: r.at.replace(":00.000Z", ":30.000Z"),
      })),
    );
    await refresh(user.id);
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).not.toBeNull();
  });
});

/** Every input is as old as its own day says. */
async function age(userId: string): Promise<void> {
  await prisma.$executeRaw`UPDATE measurement_rollups SET computed_at = bucket_start + interval '1 day' WHERE user_id = ${userId}`;
  await prisma.$executeRaw`UPDATE workouts SET updated_at = ended_at + interval '5 minutes' WHERE user_id = ${userId}`;
  await prisma.$executeRaw`UPDATE workout_samples s SET created_at = w.ended_at + interval '5 minutes' FROM workouts w WHERE w.id = s.workout_id AND w.user_id = ${userId}`;
}

const NOON = {
  now: new Date(`${TODAY}T14:00:00.000Z`),
  since: new Date(`${TODAY}T13:55:00.000Z`),
};

/** Run with the clock at noon today. */
async function inJune<T>(act: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["Date"], now: NOON.now });
  try {
    return await act();
  } finally {
    vi.useRealTimers();
  }
}

describe("a profile that is saved", () => {
  it("has the results read again only when age, sex or zone changed", async () => {
    const user = await owner();
    await history(user.id);
    await run(user, `${YESTERDAY}T17:00:00.000Z`);
    await refresh(user.id);
    const save = async (body: Record<string, unknown>) => {
      await inJune(() =>
        applyProfileUpdate(user.id, body, null, {
          authorizeEmailChange: async () => "ok",
        }),
      );
      const marked = await prisma.measurement.count({
        where: {
          userId: user.id,
          source: "COMPUTED",
          statsComputedAt: { lt: new Date(1_000) },
        },
      });
      await refresh(user.id);
      return marked;
    };
    expect(
      await save({
        gender: "MALE",
        dateOfBirth: "1986-01-01",
        timezone: "Europe/Berlin",
      }),
    ).toBe(0);
    expect(await save({ gender: "FEMALE" })).toBeGreaterThan(5);
    expect(await save({ gender: "FEMALE" })).toBe(0);
    expect(await save({ timezone: "America/New_York" })).toBeGreaterThan(5);
  });
});

describe("a workout whose day moves", () => {
  /** A workout that never had a heart-rate series. */
  const bare = (
    user: { id: string },
    at: string,
    source: "MANUAL" | "APPLE_HEALTH",
  ) =>
    makeWorkout(user, {
      startedAt: new Date(at),
      endedAt: new Date(Date.parse(at) + 3_600_000),
      durationSec: 3600,
      source,
    });

  const pulses = async (userId: string) => {
    for (let i = 14; i >= 1; i -= 1) {
      await arrive(userId, [pulse(shiftDateKey(TODAY, -i))]);
    }
  };

  const moveTo = async (userId: string, timezone: string, passes = 2) => {
    await settle(userId);
    await prisma.user.update({ where: { id: userId }, data: { timezone } });
    await inJune(() =>
      afterIdentityFieldsChanged(userId, {
        anthropometrics: false,
        timezone: true,
      }),
    );
    for (let pass = 0; pass < passes; pass += 1) {
      await refreshDailyResults(prisma, userId, NOON);
    }
  };

  it.each(["MANUAL", "APPLE_HEALTH"] as const)(
    "counts it once after the update when its old day has another workout without a series: %s",
    async (source) => {
      const user = await owner("America/New_York");
      await pulses(user.id);
      await run(user, "2026-06-05T02:00:00.000Z");
      await bare(user, "2026-06-05T16:00:00.000Z", source);
      await age(user.id);
      await storedBefore151(user.id, "2026-06-05", 200);
      await refreshDailyResults(prisma, user.id, NOON);
      expect((await impulses(user.id)).map(([day]) => day)).toEqual([
        "2026-06-04",
      ]);
      expect(await stored(user.id, "STRAIN_SCORE", "2026-06-05")).toBeNull();
    },
  );

  it.each([
    [
      "America/New_York",
      "2026-06-04T23:00:00.000Z",
      "2026-06-05",
      "2026-06-04",
    ],
    [
      "Pacific/Auckland",
      "2026-06-04T15:00:00.000Z",
      "2026-06-04",
      "2026-06-05",
    ],
  ])(
    "counts it once after a move to %s when its old day has another workout without a series",
    async (timezone, at, oldDay, newDay) => {
      const user = await owner();
      await pulses(user.id);
      await run(user, at);
      await bare(user, `${oldDay}T10:00:00.000Z`, "APPLE_HEALTH");
      await refresh(user.id);
      const [[day, impulse]] = await impulses(user.id);
      expect(day).toBe(oldDay);
      await moveTo(user.id, timezone);
      expect(await impulses(user.id)).toEqual([[newDay, impulse]]);
    },
  );

  it("moves a row of evenings in one pass, each into the day another left", async () => {
    const user = await owner();
    await pulses(user.id);
    // Each evening was easier than the one before, so no day grows by its new
    // workout before the old one has left.
    for (const [day, hr] of [
      ["2026-06-03", 175],
      ["2026-06-04", 160],
      ["2026-06-05", 145],
      ["2026-06-06", 130],
    ] as const) {
      await run(user, `${day}T23:00:00.000Z`, hr);
      await bare(user, `${shiftDateKey(day, 1)}T10:00:00.000Z`, "APPLE_HEALTH");
    }
    await refresh(user.id);
    const before = await impulses(user.id);
    expect(before.length).toBe(4);
    await moveTo(user.id, "America/New_York", 1);
    expect(await impulses(user.id)).toEqual(
      before.map(([day, value]) => [shiftDateKey(day, -1), value]),
    );
  });

  it("moves its part and keeps the part of a workout whose series is lost", async () => {
    const user = await owner();
    await pulses(user.id);
    await run(user, "2026-06-04T23:00:00.000Z");
    const other = await run(user, "2026-06-05T16:00:00.000Z");
    await refresh(user.id);
    const [[, both]] = await impulses(user.id);
    await prisma.workoutSamples.delete({ where: { workoutId: other.id } });
    await moveTo(user.id, "America/New_York");
    const after = await impulses(user.id);
    expect(after.map(([day]) => day)).toEqual(["2026-06-04", "2026-06-05"]);
    expect(after[0][1] + after[1][1]).toBeCloseTo(both, -1);
    expect(after[0][1]).toBeCloseTo(both / 2, -1);
  });

  it("keeps every day when the zone changes after a restore", async () => {
    const user = await owner();
    await pulses(user.id);
    await run(user, "2026-06-04T23:00:00.000Z");
    await run(user, "2026-06-05T16:00:00.000Z");
    await refresh(user.id);
    const load = await impulses(user.id);
    await backUpAndRestore(user.id);
    await catchUp(user.id);
    await moveTo(user.id, "America/New_York");
    expect(await impulses(user.id)).toEqual(load);
  });

  /** A day as 1.50 stored it: keyed by the UTC day, no stamp of its inputs. */
  async function storedBefore151(userId: string, day: string, trimp: number) {
    const stamp = new Date(`${shiftDateKey(day, 1)}T02:45:00.000Z`);
    await prisma.strainTrimpCache.create({
      data: {
        userId,
        day,
        dayTrimp: trimp,
        refPersonal: 100,
        trainingDays: 1,
        anchor: "population",
        updatedAt: stamp,
      },
    });
    await prisma.measurement.create({
      data: {
        userId,
        type: "STRAIN_SCORE",
        source: "COMPUTED",
        value: 70,
        unit: "score",
        measuredAt: new Date(`${day}T12:00:00.000Z`),
        externalId: `strain:${day}`,
        updatedAt: stamp,
      },
    });
  }

  it("counts an evening workout west of Greenwich once after the update", async () => {
    const user = await owner("America/New_York");
    for (let i = 14; i >= 1; i -= 1) {
      await arrive(user.id, [pulse(shiftDateKey(TODAY, -i))]);
    }
    // 22:00 on the 4th in New York; 1.50 counted it on the 5th.
    await run(user, "2026-06-05T02:00:00.000Z");
    await age(user.id);
    await storedBefore151(user.id, "2026-06-05", 120);
    await refreshDailyResults(prisma, user.id, NOON);
    expect((await impulses(user.id)).map(([day]) => day)).toEqual([
      "2026-06-04",
    ]);
    expect(await stored(user.id, "STRAIN_SCORE", "2026-06-04")).not.toBeNull();
    expect(await stored(user.id, "STRAIN_SCORE", "2026-06-05")).toBeNull();
  });

  it("counts it once when the days beside it are trained as well", async () => {
    const user = await owner("America/New_York");
    for (let i = 14; i >= 1; i -= 1) {
      await arrive(user.id, [pulse(shiftDateKey(TODAY, -i))]);
    }
    await run(user, "2026-06-04T15:00:00.000Z");
    await run(user, "2026-06-05T02:00:00.000Z");
    await run(user, "2026-06-05T15:00:00.000Z");
    await age(user.id);
    await storedBefore151(user.id, "2026-06-04", 120);
    await storedBefore151(user.id, "2026-06-05", 240);
    await refreshDailyResults(prisma, user.id, NOON);
    const [first, second] = await impulses(user.id);
    expect([first[0], second[0]]).toEqual(["2026-06-04", "2026-06-05"]);
    expect(first[1] / second[1]).toBeCloseTo(2, 1);
  });

  it("keeps the old day until the new one is stored", async () => {
    const user = await owner("America/New_York");
    await arrive(user.id, [pulse("2026-06-04"), pulse("2026-06-05")]);
    await run(user, "2026-06-05T02:00:00.000Z");
    await age(user.id);
    await storedBefore151(user.id, "2026-06-05", 120);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await refreshDailyResults(failingOn("2026-06-04"), user.id, NOON);
    expect(await impulses(user.id)).toEqual([["2026-06-05", 120]]);
    await refreshDailyResults(prisma, user.id, NOON);
    expect((await impulses(user.id)).map(([day]) => day)).toEqual([
      "2026-06-04",
    ]);
  });

  it.each([false, true])(
    "counts it once after the profile's zone changed (energy on every day: %s)",
    async (withEnergy) => {
      const user = await owner();
      for (let i = 14; i >= 1; i -= 1) {
        const day = shiftDateKey(TODAY, -i);
        await arrive(user.id, [
          pulse(day),
          ...(withEnergy ? [energy(day)] : []),
        ]);
      }
      // 01:00 on the 5th in Berlin, 19:00 on the 4th in New York.
      await run(user, "2026-06-04T23:00:00.000Z");
      await run(user, "2026-06-05T16:00:00.000Z");
      await refresh(user.id);
      const [[, both]] = await impulses(user.id);
      await settle(user.id);
      await prisma.user.update({
        where: { id: user.id },
        data: { timezone: "America/New_York" },
      });
      vi.useFakeTimers({ toFake: ["Date"], now: NOON.now });
      try {
        await afterIdentityFieldsChanged(user.id, {
          anthropometrics: false,
          timezone: true,
        });
      } finally {
        vi.useRealTimers();
      }
      await refreshDailyResults(prisma, user.id, NOON);
      const after = await impulses(user.id);
      expect(after.map(([day]) => day)).toEqual(["2026-06-04", "2026-06-05"]);
      expect(after[0][1] + after[1][1]).toBeCloseTo(both, -1);
    },
  );

  it("finds the new day even when nothing announced the zone", async () => {
    const user = await owner();
    for (let i = 14; i >= 1; i -= 1) {
      await arrive(user.id, [
        pulse(shiftDateKey(TODAY, -i)),
        energy(shiftDateKey(TODAY, -i)),
      ]);
    }
    await run(user, "2026-06-04T23:00:00.000Z");
    await refresh(user.id);
    await settle(user.id);
    await prisma.user.update({
      where: { id: user.id },
      data: { timezone: "America/New_York" },
    });
    invalidateUserTimezone(user.id);
    await refreshDailyResults(prisma, user.id, NOON);
    expect((await impulses(user.id)).map(([day]) => day)).toEqual([
      "2026-06-04",
    ]);
  });
});

/** A client on which storing one day's impulse always fails. */
function failingOn(day: string): PrismaClient {
  return prisma.$extends({
    query: {
      strainTrimpCache: {
        async upsert({ args, query }) {
          if ((args.create as { day: string }).day === day) {
            throw new Error("this day fails");
          }
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;
}

describe("a pass that meets trouble", () => {
  it("goes on past a day that always fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const user = await owner();
    await history(user.id);
    await arrive(user.id, night(TODAY, 28, 70, 240));
    const bad = shiftDateKey(TODAY, -6);
    await run(user, `${bad}T17:00:00.000Z`);
    await run(user, `${YESTERDAY}T17:00:00.000Z`);
    const result = await refreshDailyResults(failingOn(bad), user.id, {
      now: new Date(`${TODAY}T07:00:00.000Z`),
      since: new Date(Date.now() - 60_000),
    });
    expect(result.failed).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(await stored(user.id, "STRAIN_SCORE", YESTERDAY)).not.toBeNull();
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).not.toBeNull();
  });

  it("drops a workout that is deleted while its day is worked out", async () => {
    const user = await owner();
    await arrive(user.id, night(YESTERDAY, 50, 55));
    const first = await run(user, `${YESTERDAY}T08:00:00.000Z`);
    await run(user, `${YESTERDAY}T17:00:00.000Z`);
    let once = true;
    const racing = prisma.$extends({
      query: {
        strainTrimpCache: {
          async upsert({ args, query }) {
            if (once) {
              once = false;
              await prisma.workout.delete({ where: { id: first.id } });
              await markStrainDaysStale(prisma, user.id, [first.startedAt]);
            }
            return query(args);
          },
        },
      },
    }) as unknown as PrismaClient;
    await refreshDailyResults(racing, user.id, {
      now: new Date(`${TODAY}T07:00:00.000Z`),
      since: new Date(Date.now() - 1_000),
    });
    const [[, both]] = await impulses(user.id);
    await settle(user.id);
    await refresh(user.id);
    expect((await impulses(user.id))[0][1]).toBeLessThan(both * 0.7);
  });

  it("brings back the right number when a deleted score is restored", async () => {
    const user = await owner();
    await history(user.id);
    await arrive(user.id, night(TODAY, 28, 70, 240));
    await refresh(user.id);
    const row = { userId: user.id, externalId: `recovery:${YESTERDAY}` };
    const first = await stored(user.id, "RECOVERY_SCORE", YESTERDAY);
    await prisma.measurement.updateMany({ where: row, data: personDeletion() });
    const late: Reading = {
      type: "HEART_RATE_VARIABILITY",
      value: 90,
      unit: "ms",
      at: `${TODAY}T03:00:00.000Z`,
    };
    await arrive(user.id, [late]);
    await refresh(user.id);
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).toBeNull();
    await prisma.measurement.updateMany({
      where: row,
      data: { deletedAt: null, deletedByPersonAt: null },
    });

    const twin = await owner();
    await history(twin.id);
    await arrive(twin.id, [...night(TODAY, 28, 70, 240), late]);
    await refresh(twin.id);
    const right = await stored(twin.id, "RECOVERY_SCORE", YESTERDAY);
    expect(right).not.toEqual(first);
    expect(await stored(user.id, "RECOVERY_SCORE", YESTERDAY)).toEqual(right);
  });

  it("agrees when three passes run at once", async () => {
    const user = await owner();
    await history(user.id);
    await arrive(user.id, night(TODAY, 28, 70, 240));
    for (let i = 1; i <= 8; i += 1) {
      await run(user, `${shiftDateKey(TODAY, -i)}T17:00:00.000Z`);
    }
    const passes = await Promise.all([
      refresh(user.id),
      refresh(user.id),
      refresh(user.id),
    ]);
    expect(passes.map((pass) => pass.failed)).toEqual([0, 0, 0]);
    expect((await impulses(user.id)).length).toBe(8);
  });

  it("gives every person their newest day before anyone's older ones", async () => {
    const people = [await owner(), await owner()];
    for (const user of people) {
      for (let i = 20; i >= 1; i -= 1) {
        const day = shiftDateKey(TODAY, -i);
        await arrive(user.id, [pulse(day), energy(day)]);
      }
    }
    const now = nightlyPass(TODAY);
    const older = () =>
      prisma.measurement.count({
        where: {
          type: "STRAIN_SCORE",
          measuredAt: { lt: new Date(`${shiftDateKey(TODAY, -5)}T00:00:00Z`) },
        },
      });
    const first = await runStrainScore(prisma, {
      now,
      shouldStopCatchUp: () => true,
    });
    expect(first.postponed).toBe(2);
    for (const user of people) {
      expect(await stored(user.id, "STRAIN_SCORE", YESTERDAY)).not.toBeNull();
    }
    expect(await older()).toBe(0);
    const second = await runStrainScore(prisma, { now });
    expect(second.postponed).toBe(0);
    expect(await older()).toBeGreaterThan(20);
  });

  it("gives a write its own job once the waiting one has started", async () => {
    const boss = new PgBoss({ connectionString: process.env.DATABASE_URL });
    await boss.start();
    setGlobalBoss(boss);
    try {
      await boss.createQueue(DAILY_RESULTS_QUEUE, { policy: "short" });
      const start = Date.now();
      const id = `person-${start}`;
      const waiting = async () => {
        const [row] = await prisma.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pgboss.job
           WHERE name = ${DAILY_RESULTS_QUEUE} AND singleton_key = ${id}
             AND state = 'created'`;
        return row.n;
      };
      const writeAt = async (seconds: number) => {
        const clock = vi
          .spyOn(Date, "now")
          .mockReturnValue(start + seconds * 1000);
        noteDailyResultInputs(id);
        clock.mockRestore();
        await new Promise((resolve) => setTimeout(resolve, 400));
      };
      await writeAt(0);
      // The first job still waits, so the queue drops this one.
      await writeAt(295);
      expect(await waiting()).toBe(1);
      await prisma.$executeRaw`UPDATE pgboss.job SET start_after = now() - interval '1 second' WHERE singleton_key = ${id}`;
      const [job] = await boss.fetch(DAILY_RESULTS_QUEUE);
      await boss.complete(DAILY_RESULTS_QUEUE, job.id);
      expect(await waiting()).toBe(0);
      await writeAt(320);
      expect(await waiting()).toBe(1);
    } finally {
      setGlobalBoss(null);
      await boss.stop({ graceful: false });
    }
  });
});
