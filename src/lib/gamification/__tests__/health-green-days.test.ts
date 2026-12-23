import { describe, expect, it } from "vitest";

import {
  getHealthGreenDaySeries,
  holdEarnedGreenBadges,
  type HealthGreenDayInput,
  type VitalsHourBucket,
} from "../health-green-days";
import type { AchievementProgress } from "../achievements";

const TARGETS = { sysLow: 120, sysHigh: 129, diaLow: 70, diaHigh: 79 };
const BAND = { greenMin: 60, greenMax: 76 };
const dayKeyOf = (d: Date) => d.toISOString().slice(0, 10);

function bucket(
  type: VitalsHourBucket["type"],
  dayKey: string,
  value: number,
  rowCount = 1,
): VitalsHourBucket {
  return { type, dayKey, hour: 9, rowCount, valueSum: value * rowCount };
}

function input(over: Partial<HealthGreenDayInput>): HealthGreenDayInput {
  return {
    buckets: [],
    heightCm: null,
    inPregnancy: () => false,
    bpTargets: TARGETS,
    restingRows: [],
    restingProxy: [],
    pulseTarget: BAND,
    dayKeyOf,
    ...over,
  };
}

describe("blood-pressure green days follow bp-in-target", () => {
  it("counts a day whose means sit under the person's ceiling", () => {
    // 125/78 is in target for an under-65 (ceiling 129/79).
    const series = getHealthGreenDaySeries(
      input({
        buckets: [
          bucket("BLOOD_PRESSURE_SYS", "2026-12-01", 125),
          bucket("BLOOD_PRESSURE_DIA", "2026-12-01", 78),
        ],
      }),
    );
    expect(series.bp.dayKeys).toEqual(["2026-12-01"]);
  });

  it("leaves out a day over the ceiling, a hypotensive day, and every day without targets", () => {
    // The fixed band the badges used to read called 134/78 and 86/55 normal.
    const buckets = [
      bucket("BLOOD_PRESSURE_SYS", "2026-12-01", 134),
      bucket("BLOOD_PRESSURE_DIA", "2026-12-01", 78),
      bucket("BLOOD_PRESSURE_SYS", "2026-12-02", 86),
      bucket("BLOOD_PRESSURE_DIA", "2026-12-02", 55),
      bucket("BLOOD_PRESSURE_SYS", "2026-12-03", 118),
      bucket("BLOOD_PRESSURE_DIA", "2026-12-03", 74),
    ];
    expect(getHealthGreenDaySeries(input({ buckets })).bp.dayKeys).toEqual([
      "2026-12-03",
    ]);
    expect(
      getHealthGreenDaySeries(input({ buckets, bpTargets: null })).bp.dayKeys,
    ).toEqual([]);
  });
});

describe("pulse green days follow the resting heart rate", () => {
  it("judges the resting day, not the mean of every pulse reading", () => {
    // A workout day: the pulse mean is 110, the resting heart rate 64,
    // inside the band.
    const series = getHealthGreenDaySeries(
      input({
        buckets: [bucket("PULSE", "2026-12-01", 110, 40)],
        restingRows: [
          { measuredAt: new Date("2026-12-01T06:00:00Z"), value: 64 },
        ],
      }),
    );
    expect(series.pulse.dayKeys).toEqual(["2026-12-01"]);
  });

  it("falls back to the proxy on a day without a resting row, only on a day the person recorded pulse", () => {
    const series = getHealthGreenDaySeries(
      input({
        buckets: [
          bucket("PULSE", "2026-12-02", 90, 12),
          bucket("PULSE", "2026-12-03", 70, 12),
        ],
        restingProxy: [
          // In band, recorded.
          { measuredAt: new Date("2026-12-02T05:00:00Z"), value: 66 },
          // Out of band.
          { measuredAt: new Date("2026-12-03T05:00:00Z"), value: 82 },
          // In band, but nothing but an import that day.
          { measuredAt: new Date("2026-12-04T05:00:00Z"), value: 62 },
        ],
      }),
    );
    expect(series.pulse.dayKeys).toEqual(["2026-12-02"]);
  });

  it("a resting row overrides the proxy of its day", () => {
    const series = getHealthGreenDaySeries(
      input({
        buckets: [bucket("PULSE", "2026-12-05", 70, 12)],
        restingRows: [
          { measuredAt: new Date("2026-12-05T06:00:00Z"), value: 90 },
        ],
        restingProxy: [
          { measuredAt: new Date("2026-12-05T05:00:00Z"), value: 65 },
        ],
      }),
    );
    expect(series.pulse.dayKeys).toEqual([]);
  });
});

describe("a badge earned under the old rule stays earned", () => {
  const badge = (over: Partial<AchievementProgress>): AchievementProgress => ({
    id: "bp-green-7",
    metric: "bpGreenStreak",
    category: "vitals",
    titleKey: "t",
    descriptionKey: "d",
    icon: "Heart",
    format: "days",
    target: 7,
    current: 3,
    points: 10,
    unlocked: false,
    progressPercent: 43,
    completedAt: null,
    isHidden: false,
    ...over,
  });
  const at = new Date("2026-06-01T12:00:00Z");

  it("keeps a stored blood-pressure or pulse badge unlocked", () => {
    const [held] = holdEarnedGreenBadges(
      [badge({})],
      [{ achievementId: "bp-green-7", unlockedAt: at }],
    );
    expect(held.unlocked).toBe(true);
    expect(held.progressPercent).toBe(100);
    expect(held.completedAt).toBe(at.toISOString());
  });

  it("does not unlock what was never stored, nor hold any other badge", () => {
    expect(holdEarnedGreenBadges([badge({})], [])[0].unlocked).toBe(false);
    const other = badge({ id: "bmi-green-7", metric: "bmiGreenStreak" });
    expect(
      holdEarnedGreenBadges(
        [other],
        [{ achievementId: "bmi-green-7", unlockedAt: at }],
      )[0].unlocked,
    ).toBe(false);
  });
});
