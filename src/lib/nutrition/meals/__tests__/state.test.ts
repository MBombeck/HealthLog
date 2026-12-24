import { describe, expect, it } from "vitest";

import { mealState, wouldLoseNutrients } from "@/lib/nutrition/meals/state";

const full = { energy: 520, protein: 32.5, sodium: 870 };
const stored = { id: "meal-1", nutrients: full };
const loses = (
  nutrients: Record<string, number>,
  replaces: string | string[] | null | undefined,
) => wouldLoseNutrients(stored, { nutrients, replaces });

describe("the state of a meal", () => {
  it("is the same for the same amounts in any order, and pinned", () => {
    const state = mealState("meal-1", full);
    expect(
      mealState("meal-1", { sodium: 870, protein: 32.5, energy: 520 }),
    ).toBe(state);
    // Phones keep these. Another form of it would lock each of them out of
    // the meals it sent.
    expect(state).toBe("92ebB45OacJIIpvrDU2dQu");
  });

  it("differs per meal and per amount", () => {
    const state = mealState("meal-1", full);
    expect(mealState("meal-2", full)).not.toBe(state);
    expect(mealState("meal-1", { ...full, energy: 521 })).not.toBe(state);
    expect(mealState("meal-1", { energy: 520, protein: 32.5 })).not.toBe(state);
  });
});

describe("what a re-post may take out of a meal", () => {
  const part = { energy: 520, protein: 32.5 };

  it("nothing without the state it takes it from", () => {
    expect(loses(part, null)).toBe(true);
    expect(loses({ ...full, energy: 519.999 }, null)).toBe(true);
    expect(loses({}, "another")).toBe(true);
    expect(loses(part, ["another", "third"])).toBe(true);
    // More of one nutrient does not make up for less of another.
    expect(loses({ energy: 900, protein: 60 }, null)).toBe(true);
  });

  it("anything with it, alone or in a list", () => {
    const state = mealState(stored.id, full);
    expect(loses(part, state)).toBe(false);
    expect(loses({}, ["another", state])).toBe(false);
  });

  it("whatever grows, stays or comes from an app before the field", () => {
    expect(loses(full, null)).toBe(false);
    expect(loses({ ...full, water: 200, energy: 600 }, null)).toBe(false);
    expect(loses({}, undefined)).toBe(false);
  });

  it("no state names a meal that is new in the same batch", () => {
    expect(
      wouldLoseNutrients(
        { id: null, nutrients: full },
        { nutrients: part, replaces: mealState(stored.id, full) },
      ),
    ).toBe(true);
  });
});
