/**
 * v1.10.0 — computed scores (WX-E). Stress-score engine + persistence.
 *
 * The Stress score is an HONEST HRV-derived proxy (Apple Watch has no EDA
 * sensor). These tests pin:
 *   - the proxy math (HRV suppression below baseline → higher stress),
 *   - the insufficient-data gates (too few intra-day samples; no baseline),
 *   - the "store on ok, write nothing on gate" persistence + idempotency.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The post-mutation tail reads the real `@/lib/db` client, not the fake this
 * file injects, so a stored score opened a socket to a Postgres the unit job
 * does not run. The attempt failed a few hundred milliseconds later and logged
 * on the way out — after the test that started it had ended — which is how a
 * green file tore its worker's RPC channel down mid-write. Stubbed here;
 * `score-row.test.ts` asserts the wiring this stands for.
 */
vi.mock("@/lib/rollups/after-measurement-mutation", () => ({
  afterMeasurementMutation: vi.fn(async () => {}),
}));

const computeVitalsBaselineMock = vi.fn();
vi.mock("@/lib/insights/derived/baseline", () => ({
  computeVitalsBaseline: (...args: unknown[]) =>
    computeVitalsBaselineMock(...args),
  loadBaselineProfile: vi
    .fn()
    .mockResolvedValue({ ageYears: null, sex: "MALE", heightCm: 180 }),
}));

vi.mock("@/lib/rollups/measurement-read", () => ({
  loadUserSourcePriority: vi.fn(async () => null),
}));

import {
  stressProxyFromSdnn,
  persistStressScore,
  STRESS_MIN_INTRADAY_SAMPLES,
} from "../stress-score";
import { scoreDayOf } from "../score-row";

/** The scored day. */
const DAY = scoreDayOf("2026-06-01", "UTC");

function okBaseline(center: number, spread: number) {
  return {
    status: "ok" as const,
    value: { center, low: center - spread, high: center + spread, spread },
  };
}

function makePrisma(
  sdnnValues: number[],
  bySource: Record<string, number[]> = { APPLE_HEALTH: sdnnValues },
) {
  // The day's intra-day SDNN is counted and summed in SQL per source and
  // device; the fake groups the fixture values the same way.
  const groupBy = vi.fn().mockResolvedValue(
    Object.entries(bySource).map(([source, values]) => ({
      source,
      deviceType: null,
      _count: { _all: values.length },
      _sum: {
        value: values.length === 0 ? null : values.reduce((s, v) => s + v, 0),
      },
    })),
  );
  const upsert = vi.fn().mockResolvedValue({});
  const findFirst = vi.fn().mockResolvedValue(null);
  const updateMany = vi.fn().mockResolvedValue({ count: 1 });
  const findUnique = vi
    .fn()
    .mockResolvedValue({ dateOfBirth: null, gender: "MALE", heightCm: 180 });
  return {
    prisma: {
      measurement: {
        groupBy,
        upsert,
        updateMany,
        findFirst,
        findUnique: vi.fn().mockResolvedValue(null),
      },
      user: { findUnique },
    } as unknown as Parameters<typeof persistStressScore>[0],
    groupBy,
    upsert,
    findFirst,
    updateMany,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("stressProxyFromSdnn — HRV suppression → higher stress", () => {
  it("scores 0 when SDNN is at or above baseline (no inferred stress)", () => {
    expect(stressProxyFromSdnn(60, 60, 10)).toBe(0);
    expect(stressProxyFromSdnn(80, 60, 10)).toBe(0);
  });

  it("rises as SDNN drops below baseline", () => {
    // One spread below baseline → ~50 stress (recovery scorer gives ~50).
    expect(stressProxyFromSdnn(50, 60, 10)).toBeGreaterThanOrEqual(45);
    expect(stressProxyFromSdnn(50, 60, 10)).toBeLessThanOrEqual(55);
    // Two spreads below → ~100 stress.
    expect(stressProxyFromSdnn(40, 60, 10)).toBeGreaterThanOrEqual(95);
  });

  it("is monotone — lower SDNN never yields lower stress", () => {
    const a = stressProxyFromSdnn(55, 60, 10);
    const b = stressProxyFromSdnn(45, 60, 10);
    expect(b).toBeGreaterThanOrEqual(a);
  });
});

describe("persistStressScore", () => {
  it("stores a COMPUTED STRESS_SCORE row when inputs are sufficient", async () => {
    const { prisma, upsert } = makePrisma([40, 42, 38, 41]); // mean 40.25
    computeVitalsBaselineMock.mockResolvedValue(okBaseline(60, 10));

    const result = await persistStressScore(prisma, "user-1", DAY);

    expect(result.outcome).toBe("stored");
    expect(result.score).toBeGreaterThan(0);
    expect(upsert).toHaveBeenCalledTimes(1);
    const arg = upsert.mock.calls[0][0];
    expect(arg.where.userId_type_source_externalId).toEqual({
      userId: "user-1",
      type: "STRESS_SCORE",
      source: "COMPUTED",
      externalId: "stress:2026-06-01",
    });
    expect(arg.create).toMatchObject({
      type: "STRESS_SCORE",
      source: "COMPUTED",
      unit: "score",
      externalId: "stress:2026-06-01",
    });
  });

  it("scores the ladder's source when two sources report SDNN for the day", async () => {
    // WHOOP outranks Apple Health on the default `hrv` ladder. Mixed, the
    // mean would be 50 and score lower; the picked source alone sits at
    // baseline and scores no stress.
    const { prisma, upsert } = makePrisma([], {
      APPLE_HEALTH: [40, 40, 40, 40],
      WHOOP: [60, 60, 60, 60],
    });
    computeVitalsBaselineMock.mockResolvedValue(okBaseline(60, 10));

    const result = await persistStressScore(prisma, "user-1", DAY);

    expect(result.outcome).toBe("stored");
    expect(result.score).toBe(0);
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("writes NOTHING when there are too few intra-day samples", async () => {
    const { prisma, upsert } = makePrisma(
      Array(STRESS_MIN_INTRADAY_SAMPLES - 1).fill(50),
    );
    computeVitalsBaselineMock.mockResolvedValue(okBaseline(60, 10));

    const result = await persistStressScore(prisma, "user-1", DAY);

    expect(result.outcome).toBe("none");
    expect(result.reason).toBe("insufficient_intraday_samples");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("keeps the score of a day whose samples were folded since", async () => {
    const { prisma, upsert, findFirst, updateMany } = makePrisma([]);
    findFirst.mockResolvedValue({ id: "folded" });

    const result = await persistStressScore(prisma, "user-1", DAY);

    expect(result.outcome).toBe("none");
    expect(upsert).not.toHaveBeenCalled();
    // The day is confirmed as it is, so it does not come up again.
    expect(Object.keys(updateMany.mock.calls[0][0].data)).toEqual([
      "statsComputedAt",
    ]);
  });

  it("writes NOTHING when the SDNN baseline is not usable", async () => {
    const { prisma, upsert } = makePrisma([40, 42, 38, 41]);
    computeVitalsBaselineMock.mockResolvedValue({ status: "insufficient" });

    const result = await persistStressScore(prisma, "user-1", DAY);

    expect(result.outcome).toBe("none");
    expect(result.reason).toBe("insufficient_baseline");
    expect(upsert).not.toHaveBeenCalled();
  });

  it("is idempotent per user per day — re-runs upsert the same key", async () => {
    const { prisma, upsert } = makePrisma([40, 42, 38, 41]);
    computeVitalsBaselineMock.mockResolvedValue(okBaseline(60, 10));

    await persistStressScore(prisma, "user-1", DAY);
    await persistStressScore(prisma, "user-1", DAY);

    expect(upsert).toHaveBeenCalledTimes(2);
    const firstKey =
      upsert.mock.calls[0][0].where.userId_type_source_externalId;
    const secondKey =
      upsert.mock.calls[1][0].where.userId_type_source_externalId;
    expect(secondKey).toEqual(firstKey);
  });
});
