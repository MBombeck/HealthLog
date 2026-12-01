import { describe, expect, it } from "vitest";

import { mealEventMeta } from "@/lib/day/meals";
import {
  hcMealNutrients,
  hcMealType,
} from "@/lib/import/health-connect/mapper";
import { normaliseMeal } from "@/lib/nutrition/meals/write";
import {
  mealMeta,
  parseMealEventMeta,
} from "@/components/insights/nutrients/meal-format";

const NOW = new Date("2026-12-01T12:00:00.000Z");

function entry(overrides: Partial<Parameters<typeof normaliseMeal>[0]> = {}) {
  return {
    externalId: "x",
    occurredAt: new Date("2026-12-01T08:00:00.000Z"),
    endedAt: null,
    name: "Porridge",
    mealType: "breakfast" as const,
    nutrients: { energy: { amount: 350.12345, unit: "kcal" } },
    ...overrides,
  };
}

describe("normaliseMeal", () => {
  it("rounds amounts and keeps the name trimmed", () => {
    const n = normaliseMeal(entry({ name: "  Porridge " }), NOW);
    expect(n).toEqual({
      ok: true,
      value: expect.objectContaining({
        name: "Porridge",
        nutrients: { energy: 350.123 },
      }),
    });
  });

  it.each([
    [{ nutrients: { energy: { amount: 1, unit: "kJ" } } }, "unit_mismatch"],
    [{ nutrients: { dha: { amount: 1, unit: "mg" } } }, "unknown_nutrient"],
    [{ nutrients: { nope: { amount: 1, unit: "g" } } }, "unknown_nutrient"],
    [
      { nutrients: { energy: { amount: 99999, unit: "kcal" } } },
      "value_out_of_range",
    ],
    [{ occurredAt: new Date("2026-12-03T12:00:00.000Z") }, "time_invalid"],
    [{ endedAt: new Date("2026-12-01T07:00:00.000Z") }, "time_invalid"],
    [{ name: " ", nutrients: {} }, "empty"],
  ])("skips %j as %s", (overrides, reason) => {
    expect(normaliseMeal(entry(overrides), NOW)).toEqual({ ok: false, reason });
  });

  it("drops an end equal to the start and keeps a nameless meal with nutrients", () => {
    const at = new Date("2026-12-01T08:00:00.000Z");
    const n = normaliseMeal(entry({ endedAt: at, name: null }), NOW);
    expect(n).toMatchObject({ ok: true, value: { endedAt: null, name: null } });
  });
});

describe("Health Connect meals", () => {
  it("maps export columns onto catalog units", () => {
    const row: Record<string, number> = {
      energy: 520_000,
      protein: 32.5,
      total_carbohydrate: 41,
      sodium: 0.87,
      cholesterol: 0.05,
      vitamin_c: 0.012,
      total_fat: 0,
    };
    expect(hcMealNutrients((c) => row[c] ?? null)).toEqual({
      energy: { amount: 520, unit: "kcal" },
      protein: { amount: 32.5, unit: "g" },
      carbohydrates: { amount: 41, unit: "g" },
      sodium: { amount: 870, unit: "mg" },
      cholesterol: { amount: 50, unit: "mg" },
      vitamin_c: { amount: 12, unit: "mg" },
    });
  });

  it("maps meal types", () => {
    expect([0, 1, 2, 3, 4, 9, null].map(hcMealType)).toEqual([
      "unknown",
      "breakfast",
      "lunch",
      "dinner",
      "snack",
      "unknown",
      "unknown",
    ]);
  });
});

describe("the day row of a meal", () => {
  const t = (key: string, params?: Record<string, string | number>) =>
    `${key}${params ? JSON.stringify(params) : ""}`;
  const integer = (v: number) => String(Math.round(v));

  it("round-trips energy and protein through the meta code", () => {
    const meta = mealEventMeta({
      id: "m",
      occurredAt: "2026-12-01T08:00:00.000Z",
      endedAt: null,
      name: null,
      mealType: "dinner",
      source: "APPLE_HEALTH",
      nutrients: { energy: { amount: 612.4, unit: "kcal" } },
    });
    expect(meta).toBe("dinner 612 -");
    expect(parseMealEventMeta(meta)).toEqual({
      type: "dinner",
      kcal: 612,
      protein: null,
    });
  });

  it("names the type only when the title is the meal's own name", () => {
    const base = { type: "lunch" as const, kcal: 500, protein: 30 };
    expect(mealMeta({ ...base, named: false }, t, integer)).toBe(
      'nutrients.meals.kcal{"value":"500"}, nutrients.meals.protein{"value":"30"}',
    );
    expect(mealMeta({ ...base, named: true }, t, integer)).toContain(
      "nutrients.meals.type.lunch",
    );
    expect(
      mealMeta(
        { type: "unknown", kcal: null, protein: null, named: true },
        t,
        integer,
      ),
    ).toBeNull();
  });
});

describe("Health Connect day totals from meals", () => {
  it("sums the app with the most meals, the first by name on a tie", async () => {
    const { dayTotalFromMeals } =
      await import("@/lib/nutrition/meals/day-totals");
    expect(
      dayTotalFromMeals([
        { sourceApp: "b.app", nutrients: { energy: 400 } },
        { sourceApp: "a.app", nutrients: { energy: 400, protein: 20 } },
        { sourceApp: "a.app", nutrients: { energy: 300 } },
      ]),
    ).toEqual({ energy: 700, protein: 20 });
    expect(
      dayTotalFromMeals([
        { sourceApp: "b.app", nutrients: { energy: 1 } },
        { sourceApp: "a.app", nutrients: { energy: 2 } },
      ]),
    ).toEqual({ energy: 2 });
  });
});
