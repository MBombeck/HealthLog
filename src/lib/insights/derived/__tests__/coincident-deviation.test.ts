import { describe, it, expect, vi, beforeEach } from "vitest";

// The day reads pick each day's ladder-winning source; the user's ladder
// blob is read once per call. No account here has one, so the default ladders apply.
const modules = vi.hoisted(() => ({ map: {} as Record<string, boolean> }));
vi.mock("@/lib/modules/gate", () => ({
  resolveModuleMap: async () => modules.map,
}));

vi.mock("@/lib/rollups/measurement-read", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rollups/measurement-read")>()),
  loadUserSourcePriority: async () => null,
}));

// Day-mean reads fold per-day aggregates in SQL; the fake folds the mocked
// `measurement.findMany` rows with the same rules.
vi.mock("@/lib/measurements/day-aggregates", async () => ({
  readDayAggregates: (
    await import("@/lib/measurements/__tests__/fake-day-aggregates")
  ).fakeReadDayAggregates,
}));

// The latest-day mean folds in SQL; the fake folds the same rows.
vi.mock("@/lib/measurements/dense-bucket-read", async () => {
  const { makeFakeDenseBucketRead } =
    await import("@/lib/measurements/__tests__/fake-dense-bucket-read");
  const { prisma } = await import("@/lib/db");
  return makeFakeDenseBucketRead((args) =>
    (prisma.measurement.findMany as (a: unknown) => never)(args),
  );
});
vi.mock("@/lib/db", () => ({
  prisma: { measurement: { findMany: vi.fn() } },
}));
vi.mock("@/lib/rollups/measurement-coverage", () => ({
  probeRollupCoverage: vi.fn().mockResolvedValue(new Map()),
}));
vi.mock("@/lib/rollups/measurement-read-wmy", () => ({
  readBestGranularityRollups: vi.fn().mockResolvedValue(null),
}));
// v1.18.1 — the illness reframe. Default no active episode; the reframe
// test flips it. Since #1216 the reframe reads active episodes directly
// (chronic conditions included), not Rest Mode.
const restModeMock = vi.hoisted(() => ({
  hasActiveIllnessEpisode: vi.fn(async () => false as boolean),
}));
vi.mock("@/lib/illness/rest-mode", () => restModeMock);

import { prisma } from "@/lib/db";
import {
  computeCoincidentDeviation,
  classifyDeviation,
  coincidentFamilies,
  COINCIDENT_FIRE_THRESHOLD,
  sameHoursStanding,
} from "../coincident-deviation";

const PROFILE = { ageYears: 40, sex: "MALE" as const };
const NOW = new Date("2026-06-02T08:00:00Z");
const findMany = prisma.measurement.findMany as ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  findMany.mockResolvedValue([]);
  restModeMock.hasActiveIllnessEpisode.mockResolvedValue(false);
});

/** RHR + HRV each flat, then a final day that pushes both outside the band. */
function firingRows(args: { where: { type: string } }) {
  const baseline = (base: number, outlier: number) => [
    ...Array.from({ length: 9 }, (_, i) => ({
      value: base,
      measuredAt: new Date(
        `2026-05-${String(15 + i).padStart(2, "0")}T07:00:00Z`,
      ),
    })),
    { value: outlier, measuredAt: new Date("2026-06-02T07:00:00Z") },
  ];
  if (args.where.type === "RESTING_HEART_RATE") return baseline(58, 95);
  if (args.where.type === "HEART_RATE_VARIABILITY") return baseline(60, 10);
  return [];
}

/** RHR + HRV each flat (banded but inside) — the no-fire-but-banded case. */
function quietBandedRows(args: { where: { type: string } }) {
  const flat = (base: number) =>
    Array.from({ length: 10 }, (_, i) => ({
      value: base,
      measuredAt: new Date(
        `2026-05-${String(15 + i).padStart(2, "0")}T07:00:00Z`,
      ),
    }));
  if (args.where.type === "RESTING_HEART_RATE") return flat(58);
  if (args.where.type === "HEART_RATE_VARIABILITY") return flat(60);
  return [];
}

describe("classifyDeviation", () => {
  it("flags above / below / in-band", () => {
    expect(classifyDeviation("PULSE", 90, 60, 80, 70).direction).toBe("above");
    expect(classifyDeviation("PULSE", 50, 60, 80, 70).direction).toBe("below");
    expect(classifyDeviation("PULSE", 70, 60, 80, 70).direction).toBe("in");
    expect(classifyDeviation("PULSE", 70, 60, 80, 70).outside).toBe(false);
  });
});

describe("computeCoincidentDeviation", () => {
  it("returns insufficient with fewer than two banded vitals", async () => {
    // Only one vital has a usable band.
    findMany.mockImplementation(async (args: { where: { type: string } }) => {
      if (args.where.type === "RESTING_HEART_RATE") {
        return Array.from({ length: 10 }, (_, i) => ({
          value: 58,
          measuredAt: new Date(
            `2026-05-${String(15 + i).padStart(2, "0")}T07:00:00Z`,
          ),
        }));
      }
      return [];
    });
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    expect(result.status).toBe("insufficient");
    if (result.status === "insufficient") {
      expect(result.reason).toBe("too_few_banded_vitals");
    }
  });

  it("fires when ≥ 2 vitals sit outside their band on the latest day", async () => {
    // RHR + HRV each have a flat band, then a final outlier day that
    // pushes both outside the band.
    const baseline = (
      base: number,
      outlier: number,
    ): Array<{ value: number; measuredAt: Date }> => [
      ...Array.from({ length: 9 }, (_, i) => ({
        value: base,
        measuredAt: new Date(
          `2026-05-${String(15 + i).padStart(2, "0")}T07:00:00Z`,
        ),
      })),
      { value: outlier, measuredAt: new Date("2026-06-02T07:00:00Z") },
    ];
    findMany.mockImplementation(async (args: { where: { type: string } }) => {
      if (args.where.type === "RESTING_HEART_RATE") return baseline(58, 95);
      if (args.where.type === "HEART_RATE_VARIABILITY") return baseline(60, 10);
      return [];
    });
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.value.contributing.length).toBeGreaterThanOrEqual(
        COINCIDENT_FIRE_THRESHOLD,
      );
      expect(result.value.fired).toBe(true);
    }
  });

  it("does not call yesterday's outliers today's, read the next evening", async () => {
    // The outliers were taken 2026-06-02 07:00 UTC; read on the 3rd at
    // 21:00 in Berlin there is no reading today, so nothing contributes.
    findMany.mockImplementation(firingRows);
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: new Date("2026-06-03T19:00:00Z"),
      tz: "Europe/Berlin",
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.value.contributing).toEqual([]);
      expect(result.value.fired).toBe(false);
      // The vitals keep their standing and their age for the anatomy view.
      expect(result.value.vitals.every((v) => v.daysAgo === 1)).toBe(true);
    }
  });

  it("does not fire when vitals stay inside their bands", async () => {
    const flat = (base: number): Array<{ value: number; measuredAt: Date }> =>
      Array.from({ length: 10 }, (_, i) => ({
        value: base,
        measuredAt: new Date(
          `2026-05-${String(15 + i).padStart(2, "0")}T07:00:00Z`,
        ),
      }));
    findMany.mockImplementation(async (args: { where: { type: string } }) => {
      if (args.where.type === "RESTING_HEART_RATE") return flat(58);
      if (args.where.type === "HEART_RATE_VARIABILITY") return flat(60);
      return [];
    });
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.value.fired).toBe(false);
    }
  });

  it("reframes a fired flag as illness-explained while an episode is active (vitals unchanged)", async () => {
    restModeMock.hasActiveIllnessEpisode.mockResolvedValue(true);
    findMany.mockImplementation(firingRows);
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.value.fired).toBe(true);
      // Reframed — but the measured deviations are untouched.
      expect(result.value.illnessExplained).toBe(true);
      expect(result.value.contributing.length).toBeGreaterThanOrEqual(
        COINCIDENT_FIRE_THRESHOLD,
      );
    }
  });

  it("keys 'today' in the user's timezone, not UTC (D2-8)", async () => {
    // A non-UTC user (UTC+2) logs both vitals at 23:30 UTC on Jun 2 — which is
    // 01:30 LOCAL on Jun 3. Under the old UTC slice the day key would read
    // "2026-06-02"; tz-aware it must read "2026-06-03", the user's real "today".
    const TZ = "Europe/Berlin"; // UTC+2 in summer
    const NOW_LATE = new Date("2026-06-02T23:45:00Z"); // 01:45 local Jun 3
    const baseline = (
      base: number,
      outlier: number,
    ): Array<{ value: number; measuredAt: Date }> => [
      ...Array.from({ length: 9 }, (_, i) => ({
        value: base,
        measuredAt: new Date(
          `2026-05-${String(15 + i).padStart(2, "0")}T07:00:00Z`,
        ),
      })),
      // 23:30 UTC Jun 2 == 01:30 local Jun 3.
      { value: outlier, measuredAt: new Date("2026-06-02T23:30:00Z") },
    ];
    findMany.mockImplementation(async (args: { where: { type: string } }) => {
      if (args.where.type === "RESTING_HEART_RATE") return baseline(58, 95);
      if (args.where.type === "HEART_RATE_VARIABILITY") return baseline(60, 10);
      return [];
    });
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW_LATE,
      tz: TZ,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(result.value.day).toBe("2026-06-03");
      expect(result.value.fired).toBe(true);
    }
  });

  /** Flat bands for the given types, then one outlier reading today each. */
  function outliersToday(outliers: Record<string, [number, number]>) {
    return async (args: { where: { type: string } }) => {
      const pair = outliers[args.where.type];
      if (!pair) return [];
      const [base, outlier] = pair;
      return [
        ...Array.from({ length: 9 }, (_, i) => ({
          value: base,
          measuredAt: new Date(
            `2026-05-${String(15 + i).padStart(2, "0")}T07:00:00Z`,
          ),
        })),
        { value: outlier, measuredAt: new Date("2026-06-02T07:00:00Z") },
      ];
    };
  }

  it("counts systolic and diastolic as one signal: blood pressure alone does not fire", async () => {
    findMany.mockImplementation(
      outliersToday({
        BLOOD_PRESSURE_SYS: [120, 165],
        BLOOD_PRESSURE_DIA: [80, 105],
      }),
    );
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      // Both components are outside and both stay listed ...
      expect(result.value.contributing.map((v) => v.type).sort()).toEqual([
        "BLOOD_PRESSURE_DIA",
        "BLOOD_PRESSURE_SYS",
      ]);
      // ... but one reading is one signal.
      expect(coincidentFamilies(result.value.contributing)).toEqual([
        "bloodPressure",
      ]);
      expect(result.value.fired).toBe(false);
    }
  });

  it("counts resting heart rate and pulse as one signal", async () => {
    findMany.mockImplementation(
      outliersToday({ RESTING_HEART_RATE: [58, 95], PULSE: [70, 110] }),
    );
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    expect(result.status === "ok" && result.value.fired).toBe(false);
  });

  it("leaves out a vital whose module is switched off", async () => {
    findMany.mockImplementation(
      outliersToday({
        RESTING_HEART_RATE: [58, 95],
        BLOOD_PRESSURE_SYS: [120, 170],
      }),
    );
    const ask = () => computeCoincidentDeviation("u1", PROFILE, { now: NOW });
    const both = await ask();
    expect(both.status === "ok" && both.value.fired).toBe(true);
    modules.map = { recovery: false };
    try {
      const one = await ask();
      expect(one.status === "ok" && one.value.fired).toBe(false);
      expect(JSON.stringify(one)).not.toContain("RESTING_HEART_RATE");
    } finally {
      modules.map = {};
    }
  });

  it("does not let weight and glucose coincide", async () => {
    findMany.mockImplementation(
      outliersToday({ WEIGHT: [80, 90], BLOOD_GLUCOSE: [95, 180] }),
    );
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    if (result.status === "ok") {
      expect(coincidentFamilies(result.value.contributing)).toEqual([]);
      expect(result.value.fired).toBe(false);
    }
  });

  it("fires on blood pressure plus heart rate, two independent signals", async () => {
    findMany.mockImplementation(
      outliersToday({
        BLOOD_PRESSURE_SYS: [120, 165],
        BLOOD_PRESSURE_DIA: [80, 105],
        RESTING_HEART_RATE: [58, 95],
      }),
    );
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    expect(result.status).toBe("ok");
    if (result.status === "ok") {
      expect(coincidentFamilies(result.value.contributing)).toEqual([
        "bloodPressure",
        "heartRate",
      ]);
      expect(result.value.fired).toBe(true);
    }
  });

  it("does not resolve Rest Mode (no reframe) when the flag did not fire", async () => {
    // Banded but inside-band: the reframe must not even query Rest Mode.
    findMany.mockImplementation(quietBandedRows);
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
    });
    expect(result.status === "ok" && result.value.fired).toBe(false);
    expect(result.status === "ok" && result.value.illnessExplained).toBe(false);
    expect(restModeMock.hasActiveIllnessEpisode).not.toHaveBeenCalled();
  });
});

describe("glucose — a day in progress is compared with the same hours", () => {
  /** Fourteen whole days: fasting 85 at 07:00, then 160 and 150 after meals. */
  function glucoseDays(times: string[], values: number[]) {
    return Array.from({ length: 14 }, (_, i) =>
      times.map((time, j) => ({
        value: values[j],
        measuredAt: new Date(
          `2026-05-${String(18 + i).padStart(2, "0")}T${time}:00Z`,
        ),
      })),
    ).flat();
  }
  const rhrFlat = Array.from({ length: 10 }, (_, i) => ({
    value: 58,
    measuredAt: new Date(
      `2026-05-${String(20 + i).padStart(2, "0")}T06:00:00Z`,
    ),
  }));

  it("does not call a fasting morning 'below your range' against whole days", async () => {
    // 08:00 today: only the fasting reading is in. Against whole-day means
    // (~132) it read as below the range; against the same hours (85) it is
    // an ordinary morning.
    findMany.mockImplementation(async (args: { where: { type: string } }) => {
      if (args.where.type === "BLOOD_GLUCOSE") {
        return [
          ...glucoseDays(["07:00", "13:00", "19:00"], [85, 160, 150]),
          { value: 86, measuredAt: new Date("2026-06-02T07:00:00Z") },
        ];
      }
      if (args.where.type === "RESTING_HEART_RATE") return rhrFlat;
      return [];
    });
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
      tz: "UTC",
    });
    expect(result.status).toBe("ok");
    if (result.status !== "ok") return;
    const glucose = result.value.vitals.find((v) => v.type === "BLOOD_GLUCOSE");
    expect(glucose).toBeDefined();
    expect(glucose!.daysAgo).toBe(0);
    expect(glucose!.value).toBe(86);
    expect(glucose!.direction).toBe("in");
    expect(glucose!.center).toBe(85);
  });

  it("cuts earlier days at today's latest reading, not at the clock", async () => {
    // 14:00, and today holds only the 07:00 fasting value. Cut at 14:00 the
    // earlier days include their 13:00 post-meal readings (mean ~122) and the
    // morning read as low; cut at 07:00 they are fasting too.
    findMany.mockImplementation(async (args: { where: { type: string } }) => {
      if (args.where.type === "BLOOD_GLUCOSE") {
        return [
          ...glucoseDays(["07:00", "13:00", "19:00"], [85, 160, 150]),
          { value: 84, measuredAt: new Date("2026-06-02T07:00:00Z") },
        ];
      }
      if (args.where.type === "RESTING_HEART_RATE") return rhrFlat;
      return [];
    });
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: new Date("2026-06-02T14:00:00Z"),
      tz: "UTC",
    });
    if (result.status !== "ok") throw new Error("expected ok");
    const glucose = result.value.vitals.find((v) => v.type === "BLOOD_GLUCOSE");
    expect(glucose!.direction).toBe("in");
    expect(glucose!.center).toBe(85);
    expect(glucose!.basis).toBe("sameHours");
  });

  it("still flags a morning that is low against earlier mornings", async () => {
    findMany.mockImplementation(async (args: { where: { type: string } }) => {
      if (args.where.type === "BLOOD_GLUCOSE") {
        return [
          ...glucoseDays(["07:00", "13:00", "19:00"], [85, 160, 150]),
          { value: 62, measuredAt: new Date("2026-06-02T07:00:00Z") },
        ];
      }
      if (args.where.type === "RESTING_HEART_RATE") return rhrFlat;
      return [];
    });
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
      tz: "UTC",
    });
    if (result.status !== "ok") throw new Error("expected ok");
    const glucose = result.value.vitals.find((v) => v.type === "BLOOD_GLUCOSE");
    expect(glucose!.direction).toBe("below");
  });

  it("says nothing about today when earlier days have no readings at this hour", async () => {
    findMany.mockImplementation(async (args: { where: { type: string } }) => {
      if (args.where.type === "BLOOD_GLUCOSE") {
        return [
          ...glucoseDays(["19:00"], [150]),
          { value: 86, measuredAt: new Date("2026-06-02T07:00:00Z") },
        ];
      }
      if (args.where.type === "RESTING_HEART_RATE") return rhrFlat;
      if (args.where.type === "HEART_RATE_VARIABILITY") {
        return rhrFlat.map((r) => ({ ...r, value: 60 }));
      }
      return [];
    });
    const result = await computeCoincidentDeviation("u1", PROFILE, {
      now: NOW,
      tz: "UTC",
    });
    if (result.status !== "ok") throw new Error("expected ok");
    expect(
      result.value.vitals.find((v) => v.type === "BLOOD_GLUCOSE"),
    ).toBeUndefined();
  });
});

describe("sameHoursStanding", () => {
  it("reads an hourly-mean day by its day mean, not by sum / n", () => {
    // Twelve dense readings in one hour and one in another: the mean of the
    // hours' means is 100, the raw mean is 140. A type on the hourly-mean
    // reader carries `dayMean`, and that is the day's value.
    const day = (d: string, dayMean: number) => ({
      day: d,
      n: 13,
      sum: 140 * 13,
      dayMean,
    });
    const days = [
      ...Array.from({ length: 8 }, (_, i) =>
        day(`2026-05-${String(20 + i).padStart(2, "0")}`, 100),
      ),
      day("2026-06-02", 101),
    ];
    const standing = sameHoursStanding(days, "2026-06-02", "BLOOD_GLUCOSE");
    expect(standing?.value).toBe(101);
    expect(standing?.center).toBe(100);
  });

  it("falls back to sum / n where the reader has no day mean", () => {
    const days = [
      ...Array.from({ length: 8 }, (_, i) => ({
        day: `2026-05-${String(20 + i).padStart(2, "0")}`,
        n: 2,
        sum: 180,
      })),
      { day: "2026-06-02", n: 1, sum: 88 },
    ];
    const standing = sameHoursStanding(days, "2026-06-02", "BLOOD_GLUCOSE");
    expect(standing?.value).toBe(88);
    expect(standing?.center).toBe(90);
  });
});
