/**
 * v1.10.0 — computed scores (WX-C). Recovery-score engine + persistence.
 *
 * The engine reuses the READINESS derived blend (mocked here) and writes a
 * `COMPUTED RECOVERY_SCORE` row. These tests pin:
 *   - the day a wake day's row is filed under,
 *   - what the blend is asked for: the whole day, never past `now`,
 *   - that only a blend resting on that day is stored.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

import type { Derived } from "@/lib/insights/derived/types";
import type { ReadinessValue } from "@/lib/insights/derived/readiness";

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

const computeReadinessMock =
  vi.fn<(...args: unknown[]) => Promise<Derived<ReadinessValue>>>();

vi.mock("@/lib/insights/derived/readiness", () => ({
  computeReadiness: (...args: unknown[]) => computeReadinessMock(...args),
}));

import { persistRecoveryScore } from "../recovery-score";

const NOW = new Date("2026-06-02T08:30:00Z");

function okReadiness(score: number, fresh = true): Derived<ReadinessValue> {
  return {
    status: "ok",
    value: {
      score,
      band: "green",
      components: [],
      asOfDay: "2026-06-02",
      fresh,
    },
    coverage: {
      requiredInputs: 5,
      presentInputs: 4,
      historyDays: 30,
      missing: [],
    },
    confidence: { score: 80, band: "high" },
    provenance: {
      inputs: [],
      source: "DAY",
      windowDays: 30,
      computedAt: NOW.toISOString(),
    },
  };
}

function insufficientReadiness(): Derived<ReadinessValue> {
  return {
    status: "insufficient",
    coverage: {
      requiredInputs: 5,
      presentInputs: 1,
      historyDays: 0,
      missing: ["hrv"],
    },
    provenance: {
      inputs: [],
      source: "none",
      windowDays: 30,
      computedAt: NOW.toISOString(),
    },
    reason: "insufficient_components",
  };
}

function makePrisma() {
  const upsert = vi.fn().mockResolvedValue({});
  const update = vi.fn().mockResolvedValue({});
  const findUnique = vi
    .fn()
    .mockResolvedValue({ dateOfBirth: null, gender: "MALE", heightCm: 180 });
  return {
    prisma: {
      measurement: {
        upsert,
        update,
        findUnique: vi.fn().mockResolvedValue(null),
      },
      user: { findUnique },
    } as unknown as Parameters<typeof persistRecoveryScore>[0],
    upsert,
    findUnique,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("persistRecoveryScore", () => {
  const persist = (
    prisma: Parameters<typeof persistRecoveryScore>[0],
    now = NOW,
  ) => persistRecoveryScore(prisma, "user-1", "2026-06-02", "UTC", now);

  it("files the wake day's score under the day before it", async () => {
    const { prisma, upsert } = makePrisma();
    computeReadinessMock.mockResolvedValue(okReadiness(72));

    expect(await persist(prisma)).toEqual({ outcome: "stored", score: 72 });
    expect(upsert.mock.calls[0][0].create).toMatchObject({
      userId: "user-1",
      type: "RECOVERY_SCORE",
      source: "COMPUTED",
      value: 72,
      externalId: "recovery:2026-06-01",
      measuredAt: new Date("2026-06-01T12:00:00.000Z"),
    });
  });

  it("reads the day whole once it is over, and up to now while it lasts", async () => {
    const { prisma } = makePrisma();
    computeReadinessMock.mockResolvedValue(okReadiness(72));
    await persist(prisma);
    await persist(prisma, new Date("2026-06-09T08:30:00Z"));
    expect(computeReadinessMock.mock.calls.map((c) => c[2])).toEqual([
      { now: NOW, tz: "UTC", untilNow: true, toStore: true },
      {
        now: new Date("2026-06-02T23:59:59.999Z"),
        tz: "UTC",
        untilNow: true,
        toStore: true,
      },
    ]);
  });

  it("stores nothing when the blend is insufficient or of another day", async () => {
    const { prisma, upsert } = makePrisma();
    computeReadinessMock.mockResolvedValueOnce(insufficientReadiness());
    expect(await persist(prisma)).toEqual({ outcome: "none", score: null });
    computeReadinessMock.mockResolvedValueOnce(okReadiness(72, false));
    expect(await persist(prisma)).toEqual({ outcome: "none", score: null });
    expect(upsert).not.toHaveBeenCalled();
  });
});
