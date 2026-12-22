/**
 * The readiness parts added for 1.51: the night measures with their
 * per-device baseline, the load and sleep-debt parts, and the dampers.
 */
import { describe, expect, it, vi } from "vitest";

import type { SleepNight } from "@/lib/analytics/sleep-night";
import { getBpTargets } from "@/lib/analytics/bp-targets";
import { prisma } from "@/lib/db";

import {
  damperDeduction,
  READINESS_DAMPER_MAX_POINTS,
  readNativeSleepDebt,
  scoreDamper,
  scoreLoadRatio,
  scoreSleepDebt,
  sleepDebtFactor,
} from "../readiness-factors";
import {
  nightWindowsOf,
  READINESS_NIGHT_MIN_NIGHTS,
  scoreNewestNight,
  type NightMean,
} from "../readiness-night";
import { READINESS_WEIGHTS } from "../readiness";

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
      .mockResolvedValue([] as never);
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
    expect(scoreDamper(36.4, 36.0, 0.5, "lower-better")).toBe(100);
    // A drop in temperature is not the outlier.
    expect(scoreDamper(35.0, 36.0, 0.5, "lower-better")).toBe(100);
    // Twice the half-width above: the full deduction.
    expect(scoreDamper(37.0, 36.0, 0.5, "lower-better")).toBe(0);
    expect(scoreDamper(93, 97, 2, "higher-better")).toBe(0);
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
