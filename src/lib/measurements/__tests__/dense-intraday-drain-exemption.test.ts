/**
 * v1.10.0 — computed scores (WX-E). Dense intra-day retention DRAIN-EXEMPTION
 * regression guard.
 *
 * LOAD-BEARING — a regression here is silent and irreversible.
 *
 * The Stress engine reads the intra-day SDNN (and daytime HR) SHAPE across
 * the day, not a single daily mean. The destructive daily-mean drain
 * (`consolidateDailyMean`) collapses a day's per-sample rows for every type
 * in its allowlist (`HIGH_FREQUENCY_MEAN_TYPES`) to ONE daily mean and
 * SOFT-DELETES the raw rows. If `HEART_RATE_VARIABILITY` (or the daytime
 * `PULSE` the engine relies on) were ever added to that allowlist, the
 * intra-day shape Stress needs would be destroyed the next night the drain
 * ran — and the raw rows would be gone for good.
 *
 * This test pins both exclusions so a future edit that adds either type to
 * the drain's allowlist fails CI loudly. The dense intra-day retention tier
 * (`dense-intraday-retention.ts`) is the ONLY pass allowed to fold these
 * types, and it does so behind a bounded window that preserves the recent
 * intra-day samples.
 */
import { describe, expect, it } from "vitest";
import type { MeasurementType } from "@/generated/prisma/client";

import {
  CUMULATIVE_HK_TYPES,
  HIGH_FREQUENCY_MEAN_TYPES,
} from "../apple-health-mapping";
import {
  DENSE_INTRADAY_FOLD_TYPES_BY_SOURCE,
  DENSE_INTRADAY_RETENTION_TYPES,
  HEALTH_STORE_DENSE_TYPES,
} from "../dense-intraday-sources";
import { FOLDED_WINDOW_RULES } from "../folded-window";
import { INSTANT_SPECS } from "@/lib/import/health-connect/mapper";
import { HC_INSTANT_RECORD_TABLES } from "@/lib/validations/health-connect-sync";

describe("dense intra-day retention — drain exemption (WX-E)", () => {
  it("EXEMPTS HEART_RATE_VARIABILITY from the destructive daily-mean drain", () => {
    // If this fails, the nightly daily-mean drain will collapse intra-day
    // SDNN to a single daily mean + soft-delete the raw rows, destroying the
    // shape the Stress engine reads. The dense-tier retention drain is the
    // only pass allowed to fold HRV, and only out-of-window samples.
    expect(
      HIGH_FREQUENCY_MEAN_TYPES.has(
        "HEART_RATE_VARIABILITY" as MeasurementType,
      ),
    ).toBe(false);
  });

  it("EXEMPTS PULSE from the destructive daily-mean drain", () => {
    expect(HIGH_FREQUENCY_MEAN_TYPES.has("PULSE" as MeasurementType)).toBe(
      false,
    );
  });

  it("EXEMPTS OXYGEN_SATURATION from the destructive daily-mean drain", () => {
    // SpO2 is folded ONLY by the dense tier (bounded window, min/max
    // preserved). If it were added to HIGH_FREQUENCY_MEAN_TYPES too, both
    // drains would fold it and the overnight-desaturation nadir (the daily
    // MIN) would be lost the next night the mean drain ran.
    expect(
      HIGH_FREQUENCY_MEAN_TYPES.has("OXYGEN_SATURATION" as MeasurementType),
    ).toBe(false);
  });

  it("EXEMPTS every dense-tier type from the cumulative (SUM) drain too", () => {
    // HRV / HR are spot signals, never cumulative — they must not be in the
    // SUM drain either, which would also collapse + hard-delete them.
    for (const type of DENSE_INTRADAY_RETENTION_TYPES) {
      expect(CUMULATIVE_HK_TYPES.has(type)).toBe(false);
    }
  });

  it("scopes each health store's fold exactly", () => {
    expect(Array.from(HEALTH_STORE_DENSE_TYPES)).toEqual([
      "HEART_RATE_VARIABILITY",
      "PULSE",
      "OXYGEN_SATURATION",
    ]);
    const { APPLE_HEALTH, HEALTH_CONNECT } =
      DENSE_INTRADAY_FOLD_TYPES_BY_SOURCE;
    expect([...APPLE_HEALTH]).toEqual([...HEALTH_STORE_DENSE_TYPES]);
    expect([...HEALTH_CONNECT]).toEqual([
      ...HEALTH_STORE_DENSE_TYPES,
      "RESPIRATORY_RATE",
    ]);
  });

  it("folds a source's type in one pass at most", () => {
    // Two drains over the same rows would corrupt the value. The daily-mean
    // drain is Apple Health's; a type in both sets is fine for another source.
    for (const rule of FOLDED_WINDOW_RULES) {
      for (const source of rule.sources) {
        for (const type of rule.types) {
          const taking = FOLDED_WINDOW_RULES.filter(
            (other) => other.sources.includes(source) && other.types.has(type),
          );
          expect(taking, `${source} ${type}`).toHaveLength(1);
        }
      }
    }
  });

  it("folds every reading type Health Connect sends, or names why not", () => {
    // A type no pass takes piles up one row per reading for good: a watch
    // writes about a thousand respiratory rates a day.
    const KEPT_RAW: Record<string, string> = {
      WEIGHT: "a weigh-in, once a day at most",
      BODY_FAT: "a weigh-in, once a day at most",
      LEAN_BODY_MASS: "a weigh-in, once a day at most",
      BONE_MASS: "a weigh-in, once a day at most",
      TOTAL_BODY_WATER: "a weigh-in, once a day at most",
      BLOOD_PRESSURE_SYS: "a spot reading",
      BLOOD_PRESSURE_DIA: "a spot reading",
      RESTING_HEART_RATE: "one figure a day",
      BODY_TEMPERATURE: "a spot reading",
      VO2_MAX: "one figure a workout",
      HRV_RMSSD: "a night's readings, kept for the night's own measure",
      BLOOD_GLUCOSE:
        "a sensor's readings; time in range and the daily profile read each one",
    };
    const folded = DENSE_INTRADAY_FOLD_TYPES_BY_SOURCE.HEALTH_CONNECT;
    const tables = new Set<string>(Object.values(HC_INSTANT_RECORD_TABLES));
    const specs = INSTANT_SPECS.filter((spec) => tables.has(spec.table));
    expect(specs.length).toBe(tables.size);
    const seen = new Set<string>();
    for (const spec of specs) {
      const row = Object.fromEntries(spec.columns.map((c) => [c, 5]));
      for (const { type } of spec.map(row)) {
        seen.add(type);
        expect(
          folded.has(type) !== type in KEPT_RAW,
          `${type}: fold it for HEALTH_CONNECT or give the reason it stays raw`,
        ).toBe(true);
      }
    }
    expect(Object.keys(KEPT_RAW).filter((type) => !seen.has(type))).toEqual([]);
  });
});
