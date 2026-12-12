import { describe, expect, it } from "vitest";

import { resolveNutrientReference } from "@/lib/nutrients/catalog";
import {
  NUTRIENT_SHARE_MIN_DAYS,
  effectiveNutrientTarget,
  energySharesOf,
  isNutrientDayLogged,
  summariseNutrientPeriod,
  type NutrientPeriodDay,
} from "@/lib/nutrients/period-summary";

const day = (n: number) => `2026-11-${String(n).padStart(2, "0")}`;

/** Days 1..n; `amounts[i]` null is a day without a row. */
function series(amounts: Array<number | null>): NutrientPeriodDay[] {
  return amounts.map((amount, i) => ({
    day: day(i + 1),
    amount: amount ?? 0,
    logged: amount !== null,
    aboveUpperLimit: null,
  }));
}

const reference = (value: number, direction: "target" | "upperGuidance") => ({
  authority: "EFSA" as const,
  kind: "AI" as const,
  direction,
  value,
  source: "test",
});

describe("isNutrientDayLogged", () => {
  it("reads a day without a row as missing", () => {
    expect(isNutrientDayLogged({ total: 0, bySource: {} }, true)).toBe(false);
  });

  it("counts a zero a bridge or the phone sent", () => {
    expect(
      isNutrientDayLogged({ total: 0, bySource: { EXTERNAL: 0 } }, false),
    ).toBe(true);
    expect(
      isNutrientDayLogged({ total: 0, bySource: { APPLE_HEALTH: 0 } }, false),
    ).toBe(true);
  });

  it("reads a Health Connect zero as missing unless the day has energy", () => {
    const fold = { total: 0, bySource: { HEALTH_CONNECT: 0 } };
    expect(isNutrientDayLogged(fold, false)).toBe(false);
    expect(isNutrientDayLogged(fold, true)).toBe(true);
  });
});

describe("summariseNutrientPeriod", () => {
  const target = effectiveNutrientTarget(null, reference(15, "target"));

  it("averages over logged days only; a gap is not zero intake", () => {
    const s = summariseNutrientPeriod({
      code: "vitamin_d",
      days: series([10, null, 20, null, 0, 10, 10, 10, 20]),
      nutritionDays: new Set(),
      target,
    });
    // 80 over 7 logged days (the logged zero counts), not over 9.
    expect(s.mean).toBeCloseTo(80 / 7);
    expect(s.loggedDays).toBe(7);
    expect(s.daysWithIntake).toBe(6);
  });

  it("shows a share only from seven logged days on", () => {
    const six = summariseNutrientPeriod({
      code: "vitamin_d",
      days: series([15, 15, 15, 15, 15, 15]),
      nutritionDays: new Set(),
      target,
    });
    expect(six.mean).toBe(15);
    expect(six.percent).toBeNull();
    expect(six.percentOf).toBeNull();

    const seven = summariseNutrientPeriod({
      code: "vitamin_d",
      days: series(Array(NUTRIENT_SHARE_MIN_DAYS).fill(12)),
      nutritionDays: new Set(),
      target,
    });
    expect(seven.percent).toBe(80);
    expect(seven.percentOf).toBe("reference");
  });

  it("measures against the own target before the reference", () => {
    const own = effectiveNutrientTarget(
      { value: 20, direction: "target" },
      reference(15, "target"),
    );
    expect(own).toEqual({ value: 20, origin: "personal", direction: "target" });
    const s = summariseNutrientPeriod({
      code: "vitamin_d",
      days: series(Array(7).fill(10)),
      nutritionDays: new Set(),
      target: own,
    });
    expect(s.percent).toBe(50);
    expect(s.percentOf).toBe("personal");
  });

  it("counts days above a limit and gives no share for one", () => {
    const limit = effectiveNutrientTarget(
      null,
      resolveNutrientReference("sodium", "MALE"),
    );
    expect(limit?.direction).toBe("limit");
    const s = summariseNutrientPeriod({
      code: "sodium",
      days: series([2500, 1800, null, 2100, 2000, 3000, 1500, 1900]),
      nutritionDays: new Set(),
      target: limit,
    });
    expect(s.daysAboveLimit).toBe(3);
    expect(s.percent).toBeNull();
  });

  it("covers against nutrition days, water and alcohol against their own first day", () => {
    const days = series([null, 5, null, 5, null]);
    const nutritionDays = new Set([day(1), day(2), day(3)]);
    const vitK = summariseNutrientPeriod({
      code: "vitamin_k",
      days,
      nutritionDays,
      target: null,
    });
    // Days 1-3 had food, day 4 the code itself: 4 of the 5.
    expect(vitK.coverageDays).toBe(4);

    const water = summariseNutrientPeriod({
      code: "water",
      days,
      nutritionDays,
      target: null,
    });
    // From the first logged day (2) to the end: 4 days.
    expect(water.coverageDays).toBe(4);
  });

  it("has no mean and no share without a logged day", () => {
    const s = summariseNutrientPeriod({
      code: "vitamin_d",
      days: series([null, null]),
      nutritionDays: new Set(),
      target,
    });
    expect(s).toMatchObject({ mean: null, loggedDays: 0, percent: null });
  });
});

describe("energySharesOf", () => {
  it("shares energy over the days that log all three macros", () => {
    const shares = energySharesOf({
      protein: new Map([
        [day(1), 100],
        [day(2), 100],
      ]),
      carbohydrates: new Map([
        [day(1), 250],
        [day(2), 250],
      ]),
      // Day 2 logs no fat: it stays out.
      fat: new Map([[day(1), 80]]),
      alcohol: new Map(),
      weightKg: 80,
    });
    // 400 + 1000 + 720 = 2120 kcal.
    expect(shares).toEqual({
      days: 1,
      carbohydrates: 47,
      fat: 34,
      protein: 19,
      alcohol: null,
      proteinPerKg: 1.25,
    });
  });

  it("names alcohol only when some was logged", () => {
    const shares = energySharesOf({
      protein: new Map([[day(1), 100]]),
      carbohydrates: new Map([[day(1), 250]]),
      fat: new Map([[day(1), 80]]),
      alcohol: new Map([[day(1), 20]]),
      weightKg: null,
    });
    expect(shares?.alcohol).toBe(6);
    expect(shares?.proteinPerKg).toBeNull();
  });

  it("is null without such a day", () => {
    expect(
      energySharesOf({
        protein: new Map(),
        carbohydrates: new Map(),
        fat: new Map(),
        alcohol: new Map(),
        weightKg: 80,
      }),
    ).toBeNull();
  });
});
