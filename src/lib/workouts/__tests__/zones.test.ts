import { describe, it, expect } from "vitest";

import {
  computeZones,
  parseWhoopZoneDurations,
  hrMaxFromAge,
  resolveHrMax,
} from "@/lib/workouts/zones";
import type { HrSeriesPoint } from "@/lib/workouts/hr-series";

function pt(tSec: number, mean: number): HrSeriesPoint {
  return { tSec, mean, min: mean, max: mean };
}

describe("hrMaxFromAge", () => {
  it("applies Tanaka and rounds", () => {
    expect(hrMaxFromAge(40)).toBe(180); // 208 − 0.7·40
    expect(hrMaxFromAge(null)).toBeNull();
  });
});

describe("computeZones — %HRmax (tanaka)", () => {
  const hrMax = 180; // age 40 → Z1 90-108, Z3 126-144, Z5 162+

  it("folds series buckets into %HRmax zones by mean HR", () => {
    const series = [
      pt(0, 100), // 55 % → Z1
      pt(10, 135), // 75 % → Z3
      pt(20, 140), // 78 % → Z3
      pt(30, 170), // 94 % → Z5
    ];
    const zones = computeZones({
      hrMax,
      series,
      bucketSec: 10,
      whoopZoneDurations: null,
    })!;
    expect(zones.model).toBe("tanaka");
    expect(zones.hrMax).toBe(180);
    const byZone = Object.fromEntries(
      zones.zones.map((z) => [z.zone, z.seconds]),
    );
    expect(byZone[1]).toBe(10);
    expect(byZone[3]).toBe(20);
    expect(byZone[5]).toBe(10);
    expect(byZone[2]).toBe(0);
    // Bounds carry bpm edges; the top zone is open-ended.
    const z5 = zones.zones.find((z) => z.zone === 5)!;
    expect(z5.lowBpm).toBe(162);
    expect(z5.highBpm).toBeNull();
  });

  it("excludes below-Z1 (rest) time and returns null when all rest", () => {
    const series = [pt(0, 80), pt(10, 85)]; // < 50 % HRmax
    expect(
      computeZones({ hrMax, series, bucketSec: 10, whoopZoneDurations: null }),
    ).toBeNull();
  });

  it("returns null without profile age", () => {
    expect(
      computeZones({
        hrMax: null,
        series: [pt(0, 140)],
        bucketSec: 10,
        whoopZoneDurations: null,
      }),
    ).toBeNull();
  });
});

describe("computeZones — WHOOP wins", () => {
  it("uses device-reported durations over the computed series", () => {
    const zones = computeZones({
      hrMax: 180,
      series: [pt(0, 140)],
      bucketSec: 10,
      whoopZoneDurations: [60, 120, 180, 240, 300],
    })!;
    expect(zones.model).toBe("whoop");
    const seconds = zones.zones.map((z) => z.seconds);
    expect(seconds).toEqual([60, 120, 180, 240, 300]);
    // Bounds still resolve from HRmax when age is known.
    expect(zones.zones[0].lowBpm).toBe(90);
  });

  it("carries null bounds when HRmax is unknown but WHOOP zones exist", () => {
    const zones = computeZones({
      hrMax: null,
      series: [],
      bucketSec: 10,
      whoopZoneDurations: [10, 20, 30, 40, 50],
    })!;
    expect(zones.model).toBe("whoop");
    expect(zones.hrMax).toBeNull();
    expect(zones.zones[0].lowBpm).toBeNull();
  });
});

describe("parseWhoopZoneDurations", () => {
  it("maps zone_one..zone_five milliseconds to Z1..Z5 seconds", () => {
    const parsed = parseWhoopZoneDurations({
      zoneDurations: {
        zone_zero_milli: 900000,
        zone_one_milli: 60000,
        zone_two_milli: 120000,
        zone_three_milli: 0,
        zone_four_milli: 0,
        zone_five_milli: 30000,
      },
    });
    expect(parsed).toEqual([60, 120, 0, 0, 30]);
  });

  it("returns null for absent, malformed, or all-zero durations", () => {
    expect(parseWhoopZoneDurations(null)).toBeNull();
    expect(parseWhoopZoneDurations({})).toBeNull();
    expect(parseWhoopZoneDurations({ zoneDurations: "nope" })).toBeNull();
    expect(
      parseWhoopZoneDurations({ zoneDurations: { zone_one_milli: 0 } }),
    ).toBeNull();
  });
});

describe("resolveHrMax", () => {
  it("takes the device's maximum heart rate over the age estimate", () => {
    // Tanaka at 40 is 180; the band has seen 192.
    expect(hrMaxFromAge(40)).toBe(180);
    expect(resolveHrMax(40, 192)).toBe(192);
    expect(resolveHrMax(40, 191.6)).toBe(192);
  });

  it("stands in for a missing birth date", () => {
    expect(resolveHrMax(null, 188)).toBe(188);
  });

  it("falls back to the age estimate without a device value", () => {
    expect(resolveHrMax(40, null)).toBe(180);
    expect(resolveHrMax(40, undefined)).toBe(180);
    expect(resolveHrMax(null, null)).toBeNull();
  });

  it("does not believe a value outside 100 to 230 bpm", () => {
    for (const implausible of [0, 60, 99, 231, 400, Number.NaN]) {
      expect(resolveHrMax(40, implausible)).toBe(180);
    }
    expect(resolveHrMax(40, 100)).toBe(100);
    expect(resolveHrMax(40, 230)).toBe(230);
  });

  it("moves the zone bounds the detail draws", () => {
    const series = [pt(0, 150), pt(60, 150)];
    const age = computeZones({
      hrMax: resolveHrMax(40, null),
      series,
      bucketSec: 60,
      whoopZoneDurations: null,
    });
    const device = computeZones({
      hrMax: resolveHrMax(40, 200),
      series,
      bucketSec: 60,
      whoopZoneDurations: null,
    });
    // 150 bpm is 83 % of 180 (zone 4) and 75 % of 200 (zone 3).
    expect(age?.zones[3]?.seconds).toBe(120);
    expect(device?.zones[2]?.seconds).toBe(120);
    expect(device?.zones[4]?.lowBpm).toBe(180);
  });
});
