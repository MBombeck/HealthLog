/**
 * v1.41 — the progress sentence beside an active plan, and the briefing's
 * plan lines.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../bytes-codec", () => ({
  encryptToBytes: (s: string) => new TextEncoder().encode(s),
  decryptFromBytes: (b: Uint8Array) => new TextDecoder().decode(b),
}));

const state = vi.hoisted(() => ({
  rows: [] as Array<{ day: string; sum: number; n: number }>,
  briefing: true,
  coach: true,
  plans: [] as Array<Record<string, unknown>>,
  hrvMeasure: null as "HRV_RMSSD" | "HEART_RATE_VARIABILITY" | null,
  excluded: [] as string[],
}));

vi.mock("@/lib/ai/coach/history-reach-read", async () => {
  const { modelExclusionsFor } = await import("@/lib/ai/model-exclusions");
  return {
    readModelExclusions: async () => modelExclusionsFor(state.excluded),
  };
});

vi.mock("@/lib/measurements/day-aggregates", () => ({
  readDayAggregates: vi.fn(async () =>
    state.rows.map((r) => ({ ...r, segment: 0, min: 0, max: 0 })),
  ),
}));
vi.mock("@/lib/measurements/hrv-measure-read", () => ({
  readPrimaryHrvMeasure: vi.fn(async () => state.hrvMeasure),
}));
vi.mock("@/lib/ai/capabilities/gate", () => ({
  aiCapabilityForRecord: vi.fn(async () => ({
    available: state.briefing,
    reason: state.briefing ? null : "operator_disabled",
    onDeviceAllowed: true,
  })),
}));
vi.mock("@/lib/modules/gate", () => ({
  isModuleEnabled: vi.fn(async () => state.coach),
}));
vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: vi.fn(async () => "UTC"),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    coachPlan: { findMany: vi.fn(async () => state.plans) },
    user: { findUnique: vi.fn(async () => ({ unitPreference: "metric" })) },
  },
}));

import { prisma } from "@/lib/db";
import { readDayAggregates } from "@/lib/measurements/day-aggregates";
import { readPrimaryHrvMeasure } from "@/lib/measurements/hrv-measure-read";
import { DEFAULT_UNIT_PREFERENCES } from "@/lib/measurements/display-transform";

import {
  buildPlanProgressLines,
  computePlanProgress,
  plansForModels,
} from "../plan-progress";

const NOW = new Date("2026-10-06T12:00:00Z");
const START = new Date("2026-09-15T09:00:00Z");
const CTX = {
  userId: "u1",
  timeZone: "UTC",
  units: DEFAULT_UNIT_PREFERENCES,
  now: NOW,
  hrvMeasure: null,
};

function day(key: string, value: number, n = 1) {
  return { day: key, sum: value * n, n };
}

beforeEach(() => {
  state.rows = [];
  state.briefing = true;
  state.coach = true;
  state.plans = [];
  state.hrvMeasure = null;
  state.excluded = [];
  vi.clearAllMocks();
});

describe("computePlanProgress", () => {
  it("states the recent mean, the change against before, and the trend", async () => {
    state.rows = [
      day("2026-09-05", 80),
      day("2026-09-08", 80),
      day("2026-09-12", 80),
      day("2026-09-16", 79.6),
      day("2026-09-22", 79.2),
      day("2026-09-29", 78.8),
      day("2026-10-02", 78.6),
      day("2026-10-05", 78.4),
    ];
    const line = await computePlanProgress(
      { metric: "WEIGHT", startedAt: START, target: "75 kg\nby December" },
      CTX,
    );
    expect(line).toMatch(
      /^weight plan since 2026-09-15; target "75 kg by December": /,
    );
    expect(line).toContain("latest 7-day mean 78.5 kg");
    expect(line).toContain("against 80 kg in the 14 days before");
    expect(line).toMatch(/trend -0\.\d kg per week/);
  });

  it("says when there are too few readings to call it", async () => {
    state.rows = [day("2026-09-20", 79)];
    const line = await computePlanProgress(
      { metric: "WEIGHT", startedAt: START, target: null },
      CTX,
    );
    expect(line).toBe(
      "weight plan since 2026-09-15: 1 day(s) with readings since the start, too few to call progress yet.",
    );
  });

  it("reads a step plan as daily totals, not per-sample means", async () => {
    state.rows = [
      day("2026-10-01", 1000, 9),
      day("2026-10-03", 1000, 9),
      day("2026-10-05", 1000, 9),
    ];
    const line = await computePlanProgress(
      { metric: "STEPS", startedAt: START, target: null },
      CTX,
    );
    expect(line).toContain("latest 7-day mean 9000");
  });

  it("reads an HRV plan from the account's HRV measure, by its name", async () => {
    state.rows = [
      day("2026-09-20", 42),
      day("2026-09-25", 44),
      day("2026-10-04", 46),
    ];
    for (const measure of ["HRV_RMSSD", "HEART_RATE_VARIABILITY"] as const) {
      vi.mocked(readDayAggregates).mockClear();
      const line = await computePlanProgress(
        { metric: "HRV", startedAt: START, target: null },
        { ...CTX, hrvMeasure: measure },
      );
      expect(vi.mocked(readDayAggregates).mock.calls[0][0].type).toBe(measure);
      expect(line).toMatch(
        measure === "HRV_RMSSD"
          ? /^Heart-rate variability \(RMSSD\) plan since /
          : /^Heart-rate variability \(SDNN\) plan since /,
      );
    }
  });

  it("has no series for an HRV plan on an account without HRV", async () => {
    await expect(
      computePlanProgress(
        { metric: "HRV", startedAt: START, target: null },
        CTX,
      ),
    ).resolves.toBeNull();
    expect(readDayAggregates).not.toHaveBeenCalled();
  });

  it("has nothing to say about a metric without a series", async () => {
    await expect(
      computePlanProgress(
        { metric: "MEDITATION", startedAt: START, target: null },
        CTX,
      ),
    ).resolves.toBeNull();
  });
});

describe("buildPlanProgressLines", () => {
  it("reads nothing while the briefing may not reach a model", async () => {
    state.briefing = false;
    await expect(buildPlanProgressLines("u1", { now: NOW })).resolves.toEqual(
      [],
    );
    expect(prisma.coachPlan.findMany).not.toHaveBeenCalled();
  });

  it("reads nothing while the Coach module is off", async () => {
    state.coach = false;
    await expect(buildPlanProgressLines("u1", { now: NOW })).resolves.toEqual(
      [],
    );
    expect(prisma.coachPlan.findMany).not.toHaveBeenCalled();
  });

  it("gives at most two lines, from active plans only", async () => {
    state.rows = [
      day("2026-09-20", 79),
      day("2026-09-25", 79),
      day("2026-10-04", 78),
    ];
    state.plans = [1, 2, 3].map((n) => ({
      metric: "WEIGHT",
      targetEncrypted: null,
      createdAt: START,
      id: `p${n}`,
    }));
    const lines = await buildPlanProgressLines("u1", { now: NOW });
    expect(lines).toHaveLength(2);
    const where = vi.mocked(prisma.coachPlan.findMany).mock.calls[0][0]
      ?.where as Record<string, unknown>;
    expect(where).toMatchObject({ userId: "u1", status: "active" });
    // No plan names HRV: the HRV measure is not read.
    expect(readPrimaryHrvMeasure).not.toHaveBeenCalled();
  });

  it("has no line for a plan on a measure kept from models, and reads no series for it", async () => {
    state.rows = [
      day("2026-09-20", 79),
      day("2026-09-25", 79),
      day("2026-10-04", 78),
    ];
    state.plans = ["WEIGHT", "HRV", "glucose"].map((metric, n) => ({
      metric,
      targetEncrypted: null,
      createdAt: START,
      id: `p${n}`,
    }));
    state.hrvMeasure = "HRV_RMSSD";
    // Glucose as a switched-off module names it.
    state.excluded = ["weight", "hrv", "glucose"];
    await expect(buildPlanProgressLines("u1", { now: NOW })).resolves.toEqual(
      [],
    );
    expect(readDayAggregates).not.toHaveBeenCalled();
  });

  it("keeps back a plan on a measure that has no series, by its own name", async () => {
    const plans = ["MOOD", "BMI", "MEDITATION"].map((metric) => ({ metric }));
    await expect(plansForModels("u1", plans)).resolves.toEqual(plans);
    state.excluded = ["mood", "anthropometrics"];
    await expect(plansForModels("u1", plans)).resolves.toEqual([
      { metric: "MEDITATION" },
    ]);
  });

  it("reads the HRV measure once when a plan names HRV", async () => {
    state.rows = [
      day("2026-09-20", 42),
      day("2026-09-25", 44),
      day("2026-10-04", 46),
    ];
    state.hrvMeasure = "HRV_RMSSD";
    state.plans = ["HRV", "hrv"].map((metric, n) => ({
      metric,
      targetEncrypted: null,
      createdAt: START,
      id: `p${n}`,
    }));
    const lines = await buildPlanProgressLines("u1", { now: NOW });
    expect(readPrimaryHrvMeasure).toHaveBeenCalledTimes(1);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Heart-rate variability \(RMSSD\) plan/);
  });
});
