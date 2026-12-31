/**
 * The readiness parts added for 1.51: the night measures with their
 * per-device baseline, the load and sleep-debt parts, and the dampers.
 */
import { describe, expect, it, vi } from "vitest";

import type { SleepNight } from "@/lib/analytics/sleep-night";
import { getBpTargets } from "@/lib/analytics/bp-targets";
import type { MeasurementType } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { minimumBandHalfWidth } from "@/lib/measurements/value-domain";

import {
  damperDeduction,
  READINESS_DAMPER_MAX_POINTS,
  readNativeSleepDebt,
  scoreDamper,
  scoreLoadRatio,
  scoreSleepDebt,
  scoreVital,
  sleepDebtFactor,
  TEMPERATURE_DAMPER_LADDER,
} from "../readiness-factors";
import {
  nightWindowsOf,
  READINESS_NIGHT_MIN_NIGHTS,
  scoreNewestNight,
  type NightMean,
} from "../readiness-night";
import { blendReadinessComponents, READINESS_WEIGHTS } from "../readiness";

const day = (i: number) => `2026-11-${String(i).padStart(2, "0")}` as const;

function nights(
  writer: string,
  from: number,
  to: number,
  mean: (i: number) => number,
): NightMean[] {
  const out: NightMean[] = [];
  for (let i = from; i <= to; i++) {
    out.push({
      night: day(i),
      writer,
      mean: mean(i),
      count: 6,
      lastAt: new Date(`${day(i)}T06:00:00Z`),
    });
  }
  return out;
}

describe("readiness weights", () => {
  it("sum to one and weigh HRV above resting pulse", () => {
    const total = Object.values(READINESS_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(total).toBeCloseTo(1, 10);
    expect(READINESS_WEIGHTS.hrv).toBeGreaterThan(READINESS_WEIGHTS.rhr);
  });
});

describe("night measures", () => {
  it("draws each night's window from its main session", () => {
    const end = new Date("2026-11-20T06:00:00Z");
    const windows = nightWindowsOf([
      {
        night: "2026-11-20",
        awakeMinutes: 30,
        mainSession: { end, asleepMinutes: 420, timeZone: "UTC" },
      } as SleepNight,
      // A day of naps alone has no night window.
      {
        night: "2026-11-21",
        awakeMinutes: null,
        mainSession: null,
      } as SleepNight,
    ]);
    expect(windows).toEqual([
      {
        night: "2026-11-20",
        start: new Date(end.getTime() - 450 * 60_000),
        end,
      },
    ]);
  });

  it("scores the newest night against the same device's earlier nights", () => {
    const means = nights("APPLE_HEALTH:watch", 1, 20, () => 50);
    means.push(...nights("APPLE_HEALTH:watch", 21, 21, () => 40));
    const v = scoreNewestNight(means, "HRV_RMSSD");
    expect(v).toMatchObject({ day: day(21), today: 40, center: 50 });
    expect(v?.historyNights).toBe(20);
  });

  it("starts a new device's baseline afresh", () => {
    // Twenty nights from a ring, then a watch that reads higher: the
    // watch's first nights are never judged against the ring.
    const means = [
      ...nights("OURA:ring", 1, 20, () => 40),
      ...nights("APPLE_HEALTH:watch", 21, 23, () => 60),
    ];
    expect(scoreNewestNight(means, "HRV_RMSSD")).toBeNull();
    const later = [
      ...means,
      ...nights(
        "APPLE_HEALTH:watch",
        24,
        21 + READINESS_NIGHT_MIN_NIGHTS,
        () => 60,
      ),
    ];
    expect(scoreNewestNight(later, "HRV_RMSSD")).toMatchObject({
      center: 60,
      historyNights: READINESS_NIGHT_MIN_NIGHTS,
    });
  });

  it("scores the newest night's writer that has a baseline", () => {
    // A phone wrote more readings last night than the ring but has only two
    // earlier nights; the ring, with twenty, scores the night.
    const means = [
      ...nights("OURA:ring", 1, 21, (i) => (i === 21 ? 44 : 50)),
      ...nights("APPLE_HEALTH:phone", 19, 21, () => 70).map((m) => ({
        ...m,
        count: 30,
      })),
    ];
    expect(scoreNewestNight(means, "HRV_RMSSD")).toMatchObject({
      day: day(21),
      today: 44,
      center: 50,
      historyNights: 20,
    });
  });
});

describe("a vital against the usual range", () => {
  // Usual range 40 to 60 ms: the half-width is 10.
  const hrv = (today: number) =>
    scoreVital(today, 50, 10, "higher-better", "HRV_RMSSD");

  it("keeps full marks at the usual value and on the good side", () => {
    expect(hrv(50)).toBe(100);
    expect(hrv(70)).toBe(100);
  });

  it("scores half way to the edge 50 and the edge itself 0", () => {
    expect(hrv(45)).toBe(50);
    expect(hrv(40)).toBe(0);
    expect(hrv(30)).toBe(0);
    expect(scoreVital(55, 50, 10, "lower-better", "PULSE")).toBe(50);
  });

  it("does not make the smallest wobble dramatic after a run of identical nights", () => {
    // No measured spread, or next to none: the measurement's own wobble
    // (3 bpm at night, 2 by day, half a breath, 3 ms) costs half, never all.
    for (const spread of [0, 0.1, 3]) {
      expect(scoreVital(51, 50, spread, "lower-better", "PULSE")).toBe(83);
    }
    const one = (today: number, center: number, type: MeasurementType) =>
      scoreVital(today, center, 0, "lower-better", type);
    expect(one(53, 50, "PULSE")).toBe(50);
    expect(one(52, 50, "RESTING_HEART_RATE")).toBe(50);
    expect(one(14.5, 14, "RESPIRATORY_RATE")).toBe(50);
    expect(scoreVital(49, 50, 0, "higher-better", "HRV_RMSSD")).toBe(83);
  });

  it("knows the wobble of every measure readiness reads", () => {
    // A measure without its own takes one step of its display precision, and
    // a very steady person would lose everything for one millisecond.
    expect(minimumBandHalfWidth("HRV_RMSSD")).toBe(
      minimumBandHalfWidth("HEART_RATE_VARIABILITY"),
    );
    for (const type of TEMPERATURE_DAMPER_LADDER) {
      expect(minimumBandHalfWidth(type), type).toBe(0.2);
    }
  });

  it("lets a night well below the usual show in the blend", () => {
    // Two thirds of the way to the edge in both night vitals, the rest good.
    const { score } = blendReadinessComponents({
      hrv: scoreVital(43.3, 50, 10, "higher-better", "HRV_RMSSD"),
      rhr: scoreVital(56.7, 50, 10, "lower-better", "PULSE"),
      respiratory: 100,
      sleep: 88,
      mood: 65,
      load: 86,
      sleepDebt: 90,
    });
    expect(score).toBeLessThan(70);
    expect(score).toBeGreaterThanOrEqual(50);
  });
});

describe("load, sleep debt and dampers", () => {
  it("scores the 7:42-day load ratio as a part", () => {
    expect(scoreLoadRatio(30, 40)).toBe(100);
    expect(scoreLoadRatio(60, 40)).toBe(50);
    expect(scoreLoadRatio(90, 40)).toBe(0);
    expect(scoreLoadRatio(10, 0)).toBeNull();
  });

  it("scores the sleep debt: none 100, two hours 50, four hours 0", () => {
    expect(scoreSleepDebt(0)).toBe(100);
    expect(scoreSleepDebt(120)).toBe(50);
    expect(scoreSleepDebt(300)).toBe(0);
  });

  it("needs last night before it names a debt", () => {
    const five = [21, 22, 23, 24, 25].map((i) => ({
      night: day(i),
      asleepMinutes: 360,
    }));
    const factor = sleepDebtFactor(five, 40, day(25), null);
    expect(factor.value).not.toBeNull();
    expect(factor.reading?.today).toBeGreaterThan(0);
    expect(sleepDebtFactor(five, 40, day(26), null).value).toBeNull();
  });

  it("takes the device's debt when the ladder selects it, as the sleep page does", () => {
    const rested = [21, 22, 23, 24, 25].map((i) => ({
      night: day(i),
      asleepMinutes: 540,
    }));
    const native = {
      source: "WHOOP" as const,
      debtMinutes: 120,
      needMinutes: 480,
    };
    const factor = sleepDebtFactor(rested, 40, day(25), native);
    expect(factor.reading?.today).toBe(120);
    expect(factor.value).toBe(scoreSleepDebt(120));
    // Held for its own freshness window, not tied to last night's row.
    expect(sleepDebtFactor(rested, 40, day(26), native).value).toBe(50);
    expect(sleepDebtFactor(rested, 40, day(25), null).reading?.today).toBe(0);
  });

  it("reads the device's debt only for an account with a SLEEP_DEBT reading", async () => {
    const findMany = vi
      .spyOn(prisma.measurement, "findMany")
      .mockResolvedValue([]);
    const now = new Date("2026-11-25T08:00:00.000Z");
    const without = new Map([["SLEEP_DURATION", true]]);
    expect(await readNativeSleepDebt("u1", without, null, now)).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
    const withDebt = new Map([["SLEEP_DEBT", false]]);
    expect(await readNativeSleepDebt("u1", withDebt, null, now)).toBeNull();
    expect(findMany).toHaveBeenCalledTimes(1);
    findMany.mockRestore();
  });

  it("takes points off outside the band and never adds any", () => {
    // Inside the band (one half-width): nothing.
    const wrist = (today: number, spread: number) =>
      scoreDamper(today, 36.0, spread, "lower-better", "WRIST_TEMPERATURE");
    expect(wrist(36.4, 0.5)).toBe(100);
    // A drop in temperature is not the outlier.
    expect(wrist(35.0, 0.5)).toBe(100);
    // Twice the half-width above: the full deduction.
    expect(wrist(37.0, 0.5)).toBe(0);
    const oxygen = (today: number, spread: number) =>
      scoreDamper(today, 97, spread, "higher-better", "OXYGEN_SATURATION");
    expect(oxygen(93, 2)).toBe(0);
    // The band is never narrower than the measurement's own wobble.
    expect(wrist(36.1, 0.02)).toBe(100);
    expect(oxygen(96, 0.1)).toBe(100);
    expect(oxygen(95, 0)).toBe(0);
    expect(damperDeduction([100, null])).toBe(0);
    expect(damperDeduction([0, 50])).toBe(READINESS_DAMPER_MAX_POINTS * 1.5);
  });
});

describe("blood pressure target from 80", () => {
  it("covers both ESH 2023 arms", () => {
    const now = new Date("2026-12-09T12:00:00Z");
    expect(getBpTargets(new Date("1940-01-01"), "UTC", now)).toEqual({
      sysLow: 130,
      sysHigh: 150,
      diaLow: 70,
      diaHigh: 79,
    });
    expect(getBpTargets(new Date("1955-01-01"), "UTC", now)?.sysHigh).toBe(139);
  });
});
