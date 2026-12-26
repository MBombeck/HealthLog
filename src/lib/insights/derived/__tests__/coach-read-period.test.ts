/**
 * Sleep and the step-like totals are placed by night and by day. A stored row
 * of either is a piece of a night or of a day: one stage row against a band
 * of stage-row means put a night's sleep at a quarter of an hour, and today's
 * running step total against whole days read "below" every morning.
 *
 * Swept over every step-like type (`CUMULATIVE_DAY_SUM_TYPES`): a placement
 * of today is a same-hours one, or there is none and the latest completed day
 * is placed with its date.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const readLatestCanonical = vi.fn();
const readPeriodValues = vi.fn();
const computeSameTimeBaseline = vi.fn();
vi.mock("@/lib/measurements/latest-canonical", () => ({
  readLatestCanonical: (...a: unknown[]) => readLatestCanonical(...a),
}));
vi.mock("@/lib/analytics/period-values", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/analytics/period-values")>()),
  readPeriodValues: (...a: unknown[]) => readPeriodValues(...a),
}));
vi.mock("@/lib/insights/derived/same-time-baseline", () => ({
  computeSameTimeBaseline: (...a: unknown[]) => computeSameTimeBaseline(...a),
}));
vi.mock("@/lib/rollups/measurement-read", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rollups/measurement-read")>()),
  loadUserSourcePriority: async () => null,
}));
vi.mock("@/lib/db", () => ({
  prisma: { measurement: { findFirst: vi.fn(), findMany: vi.fn() } },
}));
vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));
vi.mock("@/lib/modules/gate", () => ({
  resolveModuleMap: async () => ({}),
}));
vi.mock("@/lib/ai/coach/tools/correlations-read", () => ({
  readCoachCorrelations: async () => ({ present: false }),
}));
vi.mock("@/lib/insights/derived/baseline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/insights/derived/baseline")>()),
  loadBaselineProfile: async () => ({ ageYears: 40, sex: "MALE" }),
  // The band of stored-row means: what a stage row or a running total would
  // have been placed against.
  computeVitalsBaseline: async () => ({
    status: "ok",
    value: { low: 16, high: 96, center: 50, sampleDays: 20 },
    coverage: {},
    provenance: { windowDays: 30 },
  }),
}));

import { CUMULATIVE_DAY_SUM_TYPES } from "@/lib/measurements/cumulative-day-sum";
import { isSameTimeBaselineType } from "@/lib/insights/derived/registry";
import { buildCoachReadStrip } from "@/lib/insights/derived/coach-read";
import { periodKindOf } from "@/lib/analytics/period-values";
import type { MeasurementType } from "@/generated/prisma/client";

const NOW = new Date("2026-06-20T10:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

/** `n` periods ending `lastDaysAgo` days before NOW, oldest first. */
function periods(n: number, lastDaysAgo: number, value: (i: number) => number) {
  return Array.from({ length: n }, (_, i) => {
    const at = new Date(NOW.getTime() - (lastDaysAgo + n - 1 - i) * DAY);
    return { day: at.toISOString().slice(0, 10), at, value: value(i) };
  });
}

beforeEach(() => {
  readLatestCanonical.mockReset();
  readPeriodValues.mockReset();
  computeSameTimeBaseline.mockReset();
  // Today's newest row is a running total or a stage row.
  readLatestCanonical.mockResolvedValue([
    { value: 14, measured_at: new Date("2026-06-20T08:00:00Z") },
  ]);
});

describe("coach read: sleep is placed by night", () => {
  it("places last night's time asleep against a band of nights", async () => {
    // Twenty nights of 450 to 510 minutes; the last woke this morning.
    readPeriodValues.mockResolvedValue({
      kind: "night",
      points: periods(20, 0, (i) => 450 + (i % 3) * 30),
    });
    const strip = await buildCoachReadStrip("u1", "SLEEP_DURATION", "en", {
      tz: "UTC",
      now: NOW,
    });
    expect(strip.baseline?.latest).toBe(450 + (19 % 3) * 30);
    expect(strip.baseline?.low).toBeGreaterThan(300);
    expect(strip.baseline?.high).toBeLessThan(700);
    expect(strip.baseline?.placement).toBe("within");
    expect(strip.baseline?.sampleDays).toBe(20);
    expect(readLatestCanonical).not.toHaveBeenCalled();
  });

  it("says it is still learning below seven nights", async () => {
    readPeriodValues.mockResolvedValue({
      kind: "night",
      points: periods(5, 0, () => 480),
    });
    const strip = await buildCoachReadStrip("u1", "SLEEP_DURATION", "en", {
      tz: "UTC",
      now: NOW,
    });
    expect(strip.baseline).toBeNull();
    expect(strip.learning).toBe(true);
  });
});

describe("coach read: a step-like day in progress is never held against whole days", () => {
  it("covers every step-like type as a day total", () => {
    for (const type of CUMULATIVE_DAY_SUM_TYPES) {
      expect(periodKindOf(type)).toBe("day");
    }
  });

  it.each(CUMULATIVE_DAY_SUM_TYPES)(
    "%s places today by the same hours, or the last completed day",
    async (type) => {
      // Twenty completed days of about 8,000, the last one yesterday.
      readPeriodValues.mockResolvedValue({
        kind: "day",
        points: periods(20, 1, (i) => 7800 + (i % 3) * 200),
      });
      computeSameTimeBaseline.mockResolvedValue({
        status: "ok",
        value: {
          mode: "hourly",
          dateKey: "2026-06-20",
          todayValue: 3000,
          typicalLow: 2500,
          typicalHigh: 3500,
          band: "within",
          baselineDays: 21,
        },
      });
      const strip = await buildCoachReadStrip(
        "u1",
        type as MeasurementType,
        "en",
        { tz: "UTC", now: NOW },
      );
      const b = strip.baseline;
      expect(b).not.toBeNull();
      if (b?.latestIsToday) expect(b.basis).toBe("sameHours");
      if (isSameTimeBaselineType(type)) {
        expect(b?.basis).toBe("sameHours");
        expect(b?.latest).toBe(3000);
        expect(b?.low).toBe(2500);
        expect(b?.placement).toBe("within");
      } else {
        expect(b?.basis).toBeUndefined();
        expect(b?.latestIsToday).toBe(false);
        expect(b?.latestDate).toBe("2026-06-19");
        expect(b?.latest).toBe(7800 + (19 % 3) * 200);
      }
      expect(readLatestCanonical).not.toHaveBeenCalled();
    },
  );

  it("places the last completed day when the same-hours comparison has no hours", async () => {
    readPeriodValues.mockResolvedValue({
      kind: "day",
      points: periods(20, 1, () => 8000),
    });
    computeSameTimeBaseline.mockResolvedValue({
      status: "ok",
      value: { mode: "daily_total", todayValue: 3000 },
    });
    const strip = await buildCoachReadStrip("u1", "ACTIVITY_STEPS", "en", {
      tz: "UTC",
      now: NOW,
    });
    expect(strip.baseline?.basis).toBeUndefined();
    expect(strip.baseline?.latestIsToday).toBe(false);
    expect(strip.baseline?.latest).toBe(8000);
    expect(strip.baseline?.placement).toBe("within");
  });
});
