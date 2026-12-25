import { describe, it, expect, vi, beforeEach } from "vitest";

// Day-mean reads fold per-day aggregates in SQL; the fake folds the mocked
// `measurement.findMany` rows with the same rules.
// The account's HRV measure (`hrv-measure.ts`); SDNN unless a test says so.
const hrvMeasure = vi.hoisted(() => ({
  read: vi.fn(),
}));
const modules = vi.hoisted(() => ({ map: {} as Record<string, boolean> }));
vi.mock("@/lib/modules/gate", () => ({
  resolveModuleMap: async () => modules.map,
}));

vi.mock("@/lib/measurements/hrv-measure-read", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/measurements/hrv-measure-read")
  >()),
  readPrimaryHrvMeasure: hrvMeasure.read,
}));
vi.mock("@/lib/measurements/day-aggregates", async () => ({
  readDayAggregates: (
    await import("@/lib/measurements/__tests__/fake-day-aggregates")
  ).fakeReadDayAggregates,
}));

// Dense reads fold in SQL; the fake folds the rows the mocked `findMany` serves.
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
    // The folded Sleep Score now reads the user's source priority for the
    // canonical writer-dedup ladder; default to no override.
    user: { findUnique: vi.fn().mockResolvedValue(null) },
  },
}));
// Every vital readiness reads has live readings and no rollup buckets: the
// live read path, which the fixtures below answer.
vi.mock("@/lib/rollups/measurement-coverage", () => ({
  probeRollupCoverage: vi
    .fn()
    .mockResolvedValue(
      new Map(
        [
          "RESTING_HEART_RATE",
          "HEART_RATE_VARIABILITY",
          "HRV_RMSSD",
          "RESPIRATORY_RATE",
          "PULSE",
          "OXYGEN_SATURATION",
          "WRIST_TEMPERATURE",
          "SKIN_TEMPERATURE",
          "BODY_TEMPERATURE_DEVIATION",
        ].map((type) => [type, false]),
      ),
    ),
}));
vi.mock("@/lib/rollups/measurement-read-wmy", () => ({
  readBestGranularityRollups: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: vi.fn().mockResolvedValue("UTC"),
}));

import { prisma } from "@/lib/db";
import {
  computeReadiness,
  blendReadinessComponents,
  scoreDeviation,
  READINESS_MIN_COMPONENTS,
  type ReadinessBlendKey,
} from "../readiness";
import { computeMoodStability } from "@/lib/insights/mood-patterns";

const PROFILE = { ageYears: 40, sex: "MALE" as const };
const NOW = new Date("2026-06-02T08:00:00Z");
const measurementFindMany = prisma.measurement.findMany as ReturnType<
  typeof vi.fn
>;
const moodFindMany = prisma.moodEntry.findMany as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  measurementFindMany.mockResolvedValue([]);
  moodFindMany.mockResolvedValue([]);
  hrvMeasure.read.mockResolvedValue("HEART_RATE_VARIABILITY");
});

describe("scoreDeviation", () => {
  it("scores 100 on or in the good direction (lower-better)", () => {
    expect(scoreDeviation(50, 60, 5, "lower-better")).toBe(100);
    expect(scoreDeviation(60, 60, 5, "lower-better")).toBe(100);
  });

  it("suppresses the score one spread worse (lower-better RHR elevated)", () => {
    expect(scoreDeviation(65, 60, 5, "lower-better")).toBe(50);
    expect(scoreDeviation(70, 60, 5, "lower-better")).toBe(0);
  });

  it("suppresses on an HRV drop (higher-better)", () => {
    expect(scoreDeviation(55, 60, 5, "higher-better")).toBe(50);
    expect(scoreDeviation(65, 60, 5, "higher-better")).toBe(100);
  });

  it("degrades gracefully when the spread is zero", () => {
    expect(scoreDeviation(61, 60, 0, "lower-better")).toBe(50);
    expect(scoreDeviation(59, 60, 0, "lower-better")).toBe(100);
  });
});

describe("blendReadinessComponents reweighting", () => {
  it("renormalises over present components and drops missing ones", () => {
    const raw: Record<ReadinessBlendKey, number | null> = {
      rhr: 80,
      hrv: 70,
      sleep: null,
      respiratory: null,
      mood: 60,
      load: null,
      sleepDebt: null,
    };
    const { score, components } = blendReadinessComponents(raw);
    const sleep = components.find((c) => c.key === "sleep")!;
    expect(sleep.weight).toBe(0);
    const presentSum = components
      .filter((c) => c.value !== null)
      .reduce((s, c) => s + c.weight, 0);
    expect(presentSum).toBeCloseTo(1, 5);
    expect(score).toBeGreaterThan(0);
  });
});

describe("computeReadiness gating", () => {
  it("returns insufficient below the minimum-components floor (no 1-of-N headline)", async () => {
    // No data at all → 0 components present.
    const result = await computeReadiness("u1", PROFILE, { now: NOW });
    expect(result.status).toBe("insufficient");
    if (result.status === "insufficient") {
      expect(result.reason).toBe("insufficient_components");
      expect(result.coverage.presentInputs).toBeLessThan(
        READINESS_MIN_COMPONENTS,
      );
    }
  });

  it("produces a headline once ≥ 2 deviation components are present", async () => {
    // RHR + HRV baselines: ≥ 7 distinct days each, plus a latest reading.
    const days = (type: string, base: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        value: base,
        // 10 distinct days ending today (May 24..June 2).
        measuredAt: new Date(
          new Date("2026-06-02T07:00:00Z").getTime() - i * 86_400_000,
        ),
        type,
      }));
    measurementFindMany.mockImplementation(
      async (args: { where: { type: string } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return days(type, 58);
        if (type === "HEART_RATE_VARIABILITY") return days(type, 65);
        return [];
      },
    );
    const result = await computeReadiness("u1", PROFILE, { now: NOW });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const present = result.value.components.filter((c) => c.value !== null);
      expect(present.length).toBeGreaterThanOrEqual(READINESS_MIN_COMPONENTS);
      expect(result.value.score).toBeGreaterThanOrEqual(0);
      expect(result.value.score).toBeLessThanOrEqual(100);
    }
  });

  it("knows nothing of a part whose module is switched off", async () => {
    const days = (type: string, base: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        value: base,
        measuredAt: new Date(
          new Date("2026-06-02T07:00:00Z").getTime() - i * 86_400_000,
        ),
        type,
      }));
    measurementFindMany.mockImplementation(
      async (args: { where: { type: string } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return days(type, 58);
        if (type === "HEART_RATE_VARIABILITY") return days(type, 65);
        return [];
      },
    );
    const moods = (score: number) =>
      moodFindMany.mockResolvedValue(
        Array.from({ length: 10 }, (_, i) => ({
          score: i % 2 ? score : 5,
          moodLoggedAt: new Date(Date.UTC(2026, 5, 2 - i, 7)),
        })),
      );
    const read = async () => {
      const result = await computeReadiness("u1", PROFILE, { now: NOW });
      if (result.status !== "ok") throw new Error("no readiness");
      return {
        score: result.value.score,
        parts: result.value.components.map((c) => c.key),
        asked: result.coverage.requiredInputs,
      };
    };
    moods(1);
    const withMood = await read();
    expect(withMood.parts).toContain("mood");
    modules.map = { mood: false, sleep: false, workouts: false };
    try {
      const shaky = await read();
      moods(5);
      expect(await read()).toEqual(shaky);
      expect(shaky.score).toBeGreaterThan(withMood.score);
      expect(shaky.asked).toBe(withMood.asked - 4);
      for (const part of ["mood", "sleep", "sleepDebt", "load"]) {
        expect(shaky.parts).not.toContain(part);
      }
    } finally {
      modules.map = {};
    }
  });

  it("leaves an implausible day value out of a part (plausibility bounds)", async () => {
    // A typo of 400 bpm beside today's 58, on a day without night data: the
    // resting heart rate part reads today's plausible value, as the night
    // path and the baseline do, and does not lose its points to the typo.
    const days = (type: string, base: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        value: base,
        measuredAt: new Date(
          new Date("2026-06-02T07:00:00Z").getTime() - i * 86_400_000,
        ),
        type,
      }));
    measurementFindMany.mockImplementation(
      async (args: { where: { type: unknown } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") {
          return [
            ...days(type, 58),
            {
              value: 400,
              measuredAt: new Date("2026-06-02T07:30:00Z"),
              type,
            },
          ];
        }
        if (type === "HEART_RATE_VARIABILITY") return days(type, 65);
        return [];
      },
    );
    const result = await computeReadiness("u1", PROFILE, { now: NOW });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const rhr = result.value.components.find((c) => c.key === "rhr");
    expect(rhr?.value).toBe(100);
    expect(rhr?.observed?.value).toBe(58);
  });

  it("reads local days, not 24-hour steps, around a clock change", async () => {
    // Berlin moved to summer time on 2026-03-29: that local day is 23 hours.
    const now = new Date("2026-03-30T08:00:00Z");
    const findFirst = prisma.measurement.findFirst as ReturnType<typeof vi.fn>;
    findFirst.mockResolvedValue(null);
    await computeReadiness("u1", PROFILE, { now, tz: "Europe/Berlin" });
    // The stored blend is read up to the start of yesterday (local), the
    // last instant whose wake day is before today.
    const stored = findFirst.mock.calls.map(
      ([args]) => (args as { where: { measuredAt: { lt: Date } } }).where,
    );
    expect(stored.length).toBeGreaterThan(0);
    for (const where of stored) {
      expect(where.measuredAt.lt.toISOString()).toBe(
        "2026-03-28T23:00:00.000Z",
      );
    }
    // Mood entries newest first, so the cap never drops today's.
    const mood = moodFindMany.mock.calls.map(
      ([args]) => (args as { orderBy: unknown }).orderBy,
    );
    expect(mood).toEqual([{ moodLoggedAt: "desc" }]);
  });

  it("reads mood stability by local days around a clock change", async () => {
    // Berlin moved to summer time on 2026-03-29: that local day is 23 hours.
    const now = new Date("2026-03-30T08:00:00Z"); // 10:00 local
    // Mood at 11:00 local on 22..28 March (winter time), on the 29th (summer
    // time, 23 hours before `now`) and at 09:00 local today.
    const entries = [
      ...Array.from({ length: 7 }, (_, i) => ({
        score: 3,
        moodLoggedAt: new Date(Date.UTC(2026, 2, 22 + i, 10)),
      })),
      { score: 4, moodLoggedAt: new Date("2026-03-29T09:00:00Z") },
      { score: 2, moodLoggedAt: new Date("2026-03-30T07:00:00Z") },
    ];
    moodFindMany.mockResolvedValue(entries);
    const days = (type: string, base: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        value: base,
        measuredAt: new Date(now.getTime() - 3_600_000 - i * 86_400_000),
        type,
      }));
    measurementFindMany.mockImplementation(
      async (args: { where: { type: unknown } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return days(type, 58);
        if (type === "HEART_RATE_VARIABILITY") return days(type, 65);
        return [];
      },
    );
    const result = await computeReadiness("u1", PROFILE, {
      now,
      tz: "Europe/Berlin",
    });
    // Mood entries newest first, so the cap never drops today's.
    const order = moodFindMany.mock.calls.map(
      ([args]) => (args as { orderBy: unknown }).orderBy,
    );
    expect(order).toEqual([{ moodLoggedAt: "desc" }]);
    // The 29th is its own local day, not folded into today.
    const daily = [2, 4, 3, 3, 3, 3, 3, 3, 3].map((value, dayOffset) => ({
      dayOffset,
      value,
    }));
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const mood = result.value.components.find((c) => c.key === "mood");
    expect(mood?.value).toBe(computeMoodStability(daily)?.score);
    expect(mood?.value).toBeLessThan(100);
  });

  it("reads RMSSD as the HRV part for an account whose only HRV is RMSSD", async () => {
    // Fitbit, Google Health, Garmin, Oura and WHOOP file nightly HRV as
    // `HRV_RMSSD`. Readiness reads the account's one HRV measure, so such an
    // account has an HRV part, scored against its own RMSSD baseline.
    hrvMeasure.read.mockResolvedValue("HRV_RMSSD");
    const days = (type: string, base: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        value: base,
        measuredAt: new Date(
          new Date("2026-06-02T07:00:00Z").getTime() - i * 86_400_000,
        ),
        type,
      }));
    measurementFindMany.mockImplementation(
      async (args: { where: { type: unknown } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return days(type, 58);
        if (type === "RESPIRATORY_RATE") return days(type, 14);
        if (type === "HRV_RMSSD") return days(type, 42);
        return [];
      },
    );
    const result = await computeReadiness("u1", PROFILE, { now: NOW });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const hrv = result.value.components.find((c) => c.key === "hrv");
    expect(hrv).toMatchObject({ value: 100, measure: "HRV_RMSSD" });
    const present = result.value.components.filter((c) => c.value !== null);
    expect(present.map((c) => c.key).sort()).toEqual([
      "hrv",
      "respiratory",
      "rhr",
    ]);
    expect(result.provenance.inputs).toContain("HRV_RMSSD");
    expect(result.provenance.inputs).not.toContain("HEART_RATE_VARIABILITY");
  });

  it("never reads SDNN when the account's measure is RMSSD", async () => {
    // An account with both: the HRV part is RMSSD's, and no SDNN row is read.
    hrvMeasure.read.mockResolvedValue("HRV_RMSSD");
    const days = (type: string, base: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        value: base,
        measuredAt: new Date(
          new Date("2026-06-02T07:00:00Z").getTime() - i * 86_400_000,
        ),
        type,
      }));
    measurementFindMany.mockImplementation(
      async (args: { where: { type: unknown } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return days(type, 58);
        if (type === "HRV_RMSSD") return days(type, 42);
        if (type === "HEART_RATE_VARIABILITY") return days(type, 60);
        return [];
      },
    );
    const result = await computeReadiness("u1", PROFILE, { now: NOW });
    expect(result.status).toBe("ok");
    const readTypes = measurementFindMany.mock.calls.map(
      ([args]) => (args as { where: { type: unknown } }).where.type,
    );
    expect(readTypes).toContain("HRV_RMSSD");
    expect(readTypes).not.toContain("HEART_RATE_VARIABILITY");
  });

  it("leaves the HRV part out for an account with neither measure", async () => {
    hrvMeasure.read.mockResolvedValue(null);
    const days = (type: string, base: number) =>
      Array.from({ length: 10 }, (_, i) => ({
        value: base,
        measuredAt: new Date(
          new Date("2026-06-02T07:00:00Z").getTime() - i * 86_400_000,
        ),
        type,
      }));
    measurementFindMany.mockImplementation(
      async (args: { where: { type: unknown } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return days(type, 58);
        if (type === "RESPIRATORY_RATE") return days(type, 14);
        return [];
      },
    );
    const result = await computeReadiness("u1", PROFILE, { now: NOW });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const hrv = result.value.components.find((c) => c.key === "hrv");
    expect(hrv).toMatchObject({ value: null, weight: 0 });
  });

  it("reports confidence reflecting REAL history depth, not the constant window", async () => {
    // 10 distinct backing days on a 30-day window. Pre-fix `historyDays` was
    // pinned to `windowDays` so `historyFraction` was always 1 and confidence
    // hit the ceiling; post-fix it reflects the 10/30 depth and lands below a
    // full-history blend.
    const DAY_MS = 24 * 60 * 60 * 1000;
    const days = (type: string, base: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        value: base,
        // i days before NOW so each row lands on a distinct UTC day inside
        // the 30-day window, the newest today so the blend is fresh.
        measuredAt: new Date(NOW.getTime() - i * DAY_MS),
        type,
      }));
    measurementFindMany.mockImplementation(
      async (args: { where: { type: string } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return days(type, 58, 10);
        if (type === "HEART_RATE_VARIABILITY") return days(type, 65, 10);
        return [];
      },
    );
    const shallow = await computeReadiness("u1", PROFILE, {
      now: NOW,
      windowDays: 30,
    });

    measurementFindMany.mockImplementation(
      async (args: { where: { type: string } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return days(type, 58, 30);
        if (type === "HEART_RATE_VARIABILITY") return days(type, 65, 30);
        return [];
      },
    );
    const deep = await computeReadiness("u1", PROFILE, {
      now: NOW,
      windowDays: 30,
    });

    expect(shallow.status).toBe("ok");
    expect(deep.status).toBe("ok");
    if (shallow.status === "ok" && deep.status === "ok") {
      expect(shallow.coverage.historyDays).toBe(10);
      expect(deep.coverage.historyDays).toBe(30);
      // A 10-day blend must report lower confidence than a 30-day one.
      expect(shallow.confidence.score).toBeLessThan(deep.confidence.score);
    }
  });

  it("emits null (not 0) for a vital with readings below the baseline floor (iOS F2)", async () => {
    // The user HAS recorded RHR + HRV + respiratory, but only on 2 distinct
    // days each — below the baseline-band history floor. The contributor must
    // be NULL (dropped → iOS hides it), never 0 (which would read as a real
    // worst-case sub-score). Mood + sleep carry the headline so the blend
    // still reaches the minimum-components floor.
    const DAY_MS = 24 * 60 * 60 * 1000;
    const sparse = (type: string, base: number) =>
      Array.from({ length: 2 }, (_, i) => ({
        value: base,
        measuredAt: new Date(NOW.getTime() - (i + 1) * DAY_MS),
        type,
      }));
    moodFindMany.mockResolvedValue(
      Array.from({ length: 8 }, (_, i) => ({
        score: 4,
        moodLoggedAt: new Date(
          `2026-05-${String(20 + i).padStart(2, "0")}T20:00:00Z`,
        ),
      })),
    );
    measurementFindMany.mockImplementation(
      async (args: { where: { type: string } }) => {
        const type = args.where.type;
        if (type === "RESTING_HEART_RATE") return sparse(type, 58);
        if (type === "HEART_RATE_VARIABILITY") return sparse(type, 65);
        if (type === "RESPIRATORY_RATE") return sparse(type, 14);
        if (type === "SLEEP_DURATION") {
          return [
            {
              value: 420,
              measuredAt: new Date("2026-05-31T06:00:00Z"),
              sleepStage: "ASLEEP",
            },
            {
              value: 430,
              measuredAt: new Date("2026-06-01T06:10:00Z"),
              sleepStage: "ASLEEP",
            },
            {
              value: 410,
              measuredAt: new Date("2026-06-02T06:05:00Z"),
              sleepStage: "ASLEEP",
            },
          ];
        }
        return [];
      },
    );
    const result = await computeReadiness("u1", PROFILE, { now: NOW });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      for (const key of ["rhr", "hrv", "respiratory"] as const) {
        const c = result.value.components.find((x) => x.key === key)!;
        expect(c.value).toBeNull();
        expect(c.value).not.toBe(0);
      }
    }
  });

  it("provenance source is 'live' for a blend backed only by sleep + mood", async () => {
    // No vital readings (RHR/HRV/resp all gate). Mood entries present + a
    // scorable sleep night → the two present components are both live reads,
    // so the source chip must read 'live', never DAY.
    moodFindMany.mockResolvedValue(
      Array.from({ length: 8 }, (_, i) => ({
        score: 4,
        moodLoggedAt: new Date(
          `2026-05-${String(20 + i).padStart(2, "0")}T20:00:00Z`,
        ),
      })),
    );
    measurementFindMany.mockImplementation(
      async (args: { where: { type: string } }) => {
        const type = args.where.type;
        if (type === "SLEEP_DURATION") {
          // Three scorable nights so the sleep score lights up.
          return [
            {
              value: 420,
              measuredAt: new Date("2026-05-31T06:00:00Z"),
              sleepStage: "ASLEEP",
            },
            {
              value: 430,
              measuredAt: new Date("2026-06-01T06:10:00Z"),
              sleepStage: "ASLEEP",
            },
            {
              value: 410,
              measuredAt: new Date("2026-06-02T06:05:00Z"),
              sleepStage: "ASLEEP",
            },
          ];
        }
        return [];
      },
    );
    const result = await computeReadiness("u1", PROFILE, { now: NOW });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      const present = result.value.components.filter((c) => c.value !== null);
      const keys = present.map((c) => c.key).sort();
      expect(keys).toEqual(["mood", "sleep"]);
      expect(result.provenance.source).toBe("live");
    }
  });
});
