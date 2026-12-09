import { describe, expect, it } from "vitest";

import { SOURCE_PRIORITY_METRIC_KEYS } from "@/lib/validations/source-priority";
import { CUMULATIVE_HK_TYPES } from "../apple-health-mapping";
import {
  CUMULATIVE_DAY_SUM_TYPES,
  cumulativeMetricKey,
  isCumulativeDaySumType,
  metricKeyForType,
  pickCumulativeDaySum,
} from "../cumulative-day-sum";
import { RANKED_TYPES } from "@/lib/analytics/source-rank-sql";

/**
 * v1.4.36 — pickCumulativeDaySum unit tests.
 *
 * The helper bucket-and-sums a series of cumulative samples per
 * `dayKey(measuredAt)`. Tested in pure ISO-date space so the
 * tz-aware caller (analytics route) can layer its own `userDayKey`
 * on top without dragging a TZ runtime into the helper.
 */

// Use an ISO-date key so the test stays deterministic without a TZ.
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

describe("pickCumulativeDaySum", () => {
  it("returns an empty array when the input is empty", () => {
    expect(pickCumulativeDaySum([], isoDay)).toEqual([]);
  });

  it("sums a single source within one day to one point", () => {
    const result = pickCumulativeDaySum(
      [
        { measuredAt: new Date("2026-05-17T08:00:00Z"), value: 1200 },
        { measuredAt: new Date("2026-05-17T12:30:00Z"), value: 2500 },
        { measuredAt: new Date("2026-05-17T19:45:00Z"), value: 4300 },
      ],
      isoDay,
    );
    expect(result).toHaveLength(1);
    expect(result[0].value).toBe(8000);
    // The bucket's date is the latest measuredAt in that bucket.
    expect(result[0].date.toISOString()).toBe("2026-05-17T19:45:00.000Z");
  });

  it("preserves source-priority ordering by ignoring it (caller's job)", () => {
    // The helper does not look at `source`. Two sources collapsed in
    // ONE bucket would double-count — the analytics route prevents
    // that by running `pickCanonicalSourceRows` first. The helper's
    // contract is: trust the input order, just bucket-and-sum.
    const result = pickCumulativeDaySum(
      [
        { measuredAt: new Date("2026-05-17T08:00:00Z"), value: 1000 },
        { measuredAt: new Date("2026-05-17T08:00:00Z"), value: 1500 },
      ],
      isoDay,
    );
    expect(result).toHaveLength(1);
    expect(result[0].value).toBe(2500);
  });

  it("buckets multiple days and only sums within each day", () => {
    const result = pickCumulativeDaySum(
      [
        // Day 1 — total 5000
        { measuredAt: new Date("2026-05-15T08:00:00Z"), value: 2000 },
        { measuredAt: new Date("2026-05-15T20:00:00Z"), value: 3000 },
        // Day 2 — total 1200
        { measuredAt: new Date("2026-05-16T09:00:00Z"), value: 700 },
        { measuredAt: new Date("2026-05-16T11:00:00Z"), value: 500 },
        // Day 3 — total 9000 (today)
        { measuredAt: new Date("2026-05-17T07:00:00Z"), value: 4000 },
        { measuredAt: new Date("2026-05-17T13:00:00Z"), value: 5000 },
      ],
      isoDay,
    );
    expect(result).toHaveLength(3);
    expect(result.map((p) => p.value)).toEqual([5000, 1200, 9000]);
    // Output is sorted ascending by date.
    expect(result[0].date.toISOString()).toBe("2026-05-15T20:00:00.000Z");
    expect(result[2].date.toISOString()).toBe("2026-05-17T13:00:00.000Z");
  });

  it("each bucket's date is the latest measuredAt in that bucket", () => {
    const result = pickCumulativeDaySum(
      [
        { measuredAt: new Date("2026-05-17T07:00:00Z"), value: 100 },
        { measuredAt: new Date("2026-05-17T15:00:00Z"), value: 200 },
        { measuredAt: new Date("2026-05-17T10:00:00Z"), value: 50 },
      ],
      isoDay,
    );
    expect(result).toHaveLength(1);
    expect(result[0].date.toISOString()).toBe("2026-05-17T15:00:00.000Z");
    expect(result[0].value).toBe(350);
  });
});

describe("isCumulativeDaySumType", () => {
  it("returns true for every metric in the canonical list", () => {
    for (const t of CUMULATIVE_DAY_SUM_TYPES) {
      expect(isCumulativeDaySumType(t)).toBe(true);
    }
  });

  it("returns false for non-cumulative types", () => {
    expect(isCumulativeDaySumType("BLOOD_PRESSURE_SYSTOLIC")).toBe(false);
    expect(isCumulativeDaySumType("WEIGHT")).toBe(false);
    expect(isCumulativeDaySumType("SLEEP_DURATION")).toBe(false);
    expect(isCumulativeDaySumType("MOOD")).toBe(false);
  });
});

describe("CUMULATIVE_DAY_SUM_TYPES / CUMULATIVE_HK_TYPES parity", () => {
  // v1.4.37 — single source of truth. The day-sum array is derived
  // from `CUMULATIVE_HK_TYPES` so adding a sixth cumulative HK type to
  // the mapping module automatically flows through every downstream
  // consumer (analytics route, exports, chart). The set equivalence
  // guard pins the contract — divergence is impossible at runtime, but
  // a future refactor that flips the derivation back to a literal
  // would trip this assertion before shipping.
  it("matches CUMULATIVE_HK_TYPES membership exactly", () => {
    expect(new Set(CUMULATIVE_DAY_SUM_TYPES)).toEqual(CUMULATIVE_HK_TYPES);
  });
});

describe("cumulativeMetricKey", () => {
  // v1.4.37 — pinned mapping from MeasurementType →
  // SourcePriorityMetricKey for the cumulative analytics fast-path.
  // Every member of CUMULATIVE_HK_TYPES must resolve either to a real
  // SourcePriorityMetricKey (so the canonical-source picker fires) or
  // to `null` (so the picker's no-ladder pass-through branch runs).
  // A new cumulative HK type without an explicit map entry falls
  // through to the default branch (returns null) — that's the
  // intended escape hatch for types like TIME_IN_DAYLIGHT that have
  // no clinical competitor; pin the audit here so the operator is
  // forced to think about it.
  it("returns a known SourcePriorityMetricKey or null for every CUMULATIVE_HK_TYPES member", () => {
    const validKeys = new Set<string>(SOURCE_PRIORITY_METRIC_KEYS);
    for (const type of CUMULATIVE_HK_TYPES) {
      const key = cumulativeMetricKey(type);
      if (key !== null) {
        expect(validKeys.has(key)).toBe(true);
      }
    }
  });

  it("explicitly maps the four metrics that own a SourcePriorityMetricKey ladder", () => {
    expect(cumulativeMetricKey("ACTIVITY_STEPS")).toBe("steps");
    expect(cumulativeMetricKey("ACTIVE_ENERGY_BURNED")).toBe("activeEnergy");
    expect(cumulativeMetricKey("WALKING_RUNNING_DISTANCE")).toBe(
      "walkingRunningDistance",
    );
    expect(cumulativeMetricKey("FLIGHTS_CLIMBED")).toBe("flightsClimbed");
  });

  it("puts resting energy on the active-energy ladder", () => {
    // Garmin and Apple Health both write a day total of resting energy;
    // without a ladder every day reader added the two.
    expect(cumulativeMetricKey("BASAL_ENERGY_BURNED")).toBe("activeEnergy");
    expect(metricKeyForType("BASAL_ENERGY_BURNED")).toBe("activeEnergy");
    expect(RANKED_TYPES).toContain("BASAL_ENERGY_BURNED");
  });

  it("returns null for TIME_IN_DAYLIGHT (no clinical competitor today)", () => {
    expect(cumulativeMetricKey("TIME_IN_DAYLIGHT")).toBeNull();
  });
});

describe("metricKeyForType — source-priority ladder coverage (v1.18.10 I-5)", () => {
  // Every type in RANKED_TYPES drives the SQL source-collapse CASE
  // (`buildSourceRankCase` skips a type whose `metricKeyForType` is null).
  // A ranked type that resolves to null would make `collapseRollupRowsBySource`
  // fall to the alphabetical rank-90 tiebreak — nondeterministic the instant a
  // second producer for that type is enabled. Pin the contract so a future
  // ranked type cannot ship without its metric key.
  it("resolves every RANKED_TYPES member to a non-null SourcePriorityMetricKey", () => {
    for (const type of RANKED_TYPES) {
      expect(metricKeyForType(type)).not.toBeNull();
    }
  });

  it("ladders STRESS_SCORE so the COMPUTED-vs-device producer is deterministic", () => {
    expect(metricKeyForType("STRESS_SCORE")).toBe("stress");
    expect(RANKED_TYPES).toContain("STRESS_SCORE");
  });

  it("ranks RMSSD HRV on its own ladder, never on SDNN's (#1110)", () => {
    // Since iOS 27 Apple Health writes RMSSD next to WHOOP / Oura / Polar,
    // so a day can hold it from two sources.
    expect(metricKeyForType("HRV_RMSSD")).toBe("hrvRmssd");
    expect(metricKeyForType("HEART_RATE_VARIABILITY")).toBe("hrv");
    expect(RANKED_TYPES).toContain("HRV_RMSSD");
  });
});
