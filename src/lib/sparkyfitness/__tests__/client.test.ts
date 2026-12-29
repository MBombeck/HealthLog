import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const safeFetchMock = vi.fn();

vi.mock("@/lib/safe-fetch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/safe-fetch")>();
  return {
    ...actual,
    safeFetch: (...args: unknown[]) => safeFetchMock(...args),
  };
});

import { SafeFetchError } from "@/lib/safe-fetch";
import {
  fetchCustomNutrientUnits,
  fetchFoodEntriesRange,
  fetchWaterIntakeDay,
  parseFoodEntriesResponse,
  parseWaterIntakeResponse,
  SPARKYFITNESS_MAX_BODY_BYTES,
  SparkyFitnessApiError,
  SparkyFitnessPolicyError,
} from "../client";

const ORIGINAL_ENV = process.env.SPARKYFITNESS_PRIVATE_ORIGINS;

beforeEach(() => {
  safeFetchMock.mockReset();
  delete process.env.SPARKYFITNESS_PRIVATE_ORIGINS;
});

afterEach(() => {
  if (ORIGINAL_ENV === undefined) {
    delete process.env.SPARKYFITNESS_PRIVATE_ORIGINS;
  } else {
    process.env.SPARKYFITNESS_PRIVATE_ORIGINS = ORIGINAL_ENV;
  }
});

describe("parseFoodEntriesResponse — scaling and nutrient mapping", () => {
  it("scales nutrient values by quantity / serving_size and tolerates unknown fields", () => {
    const parsed = parseFoodEntriesResponse(
      [
        {
          id: 42,
          entry_date: "2026-04-10",
          entry_time: "08:15:00",
          meal_type: "breakfast",
          food_name: "Oatmeal & espresso",
          quantity: "150",
          serving_size: "100",
          calories: 380,
          protein: 13.5,
          carbs: 66,
          fat: 7,
          saturated_fat: 1.2,
          polyunsaturated_fat: 2.4,
          monounsaturated_fat: 2.1,
          trans_fat: 0,
          dietary_fiber: 10,
          sugars: 1.5,
          cholesterol: 0,
          sodium: 6,
          potassium: 400,
          calcium: 54,
          iron: 4.2,
          vitamin_a: 120,
          vitamin_c: 8,
          caffeine_mg: 60,
          alcohol_g: 0,
          future_upstream_field: { ignored: true },
        },
      ],
      "Europe/Berlin",
    );

    expect(parsed.skippedInvalidServing).toBe(0);
    expect(parsed.skippedInvalidRow).toBe(0);
    expect(parsed.seenExternalIds).toEqual(new Set(["sf:42"]));
    expect(parsed.entries).toHaveLength(1);

    const entry = parsed.entries[0]!;
    expect(entry.externalId).toBe("sf:42");
    expect(entry.name).toBe("Oatmeal & espresso");
    expect(entry.mealType).toBe("breakfast");
    // 1.5x scaling across every mapped catalog nutrient:
    expect(entry.nutrients.energy).toEqual({ amount: 570, unit: "kcal" });
    expect(entry.nutrients.protein).toEqual({ amount: 20.25, unit: "g" });
    expect(entry.nutrients.carbohydrates).toEqual({ amount: 99, unit: "g" });
    expect(entry.nutrients.fat).toEqual({ amount: 10.5, unit: "g" });
    expect(entry.nutrients.saturated_fat).toEqual({ amount: 1.8, unit: "g" });
    expect(entry.nutrients.polyunsaturated_fat).toEqual({
      amount: 3.6,
      unit: "g",
    });
    expect(entry.nutrients.monounsaturated_fat).toEqual({
      amount: 3.15,
      unit: "g",
    });
    expect(entry.nutrients.trans_fat).toBeUndefined();
    expect(entry.nutrients.fiber).toEqual({ amount: 15, unit: "g" });
    expect(entry.nutrients.sugar).toEqual({ amount: 2.25, unit: "g" });
    expect(entry.nutrients.sodium).toEqual({ amount: 9, unit: "mg" });
    expect(entry.nutrients.potassium).toEqual({ amount: 600, unit: "mg" });
    expect(entry.nutrients.calcium).toEqual({ amount: 81, unit: "mg" });
    expect(entry.nutrients.iron).toEqual({ amount: 6.3, unit: "mg" });
    expect(entry.nutrients.vitamin_a).toEqual({ amount: 180, unit: "ug" });
    expect(entry.nutrients.vitamin_c).toEqual({ amount: 12, unit: "mg" });
    expect(entry.nutrients.caffeine).toEqual({ amount: 90, unit: "mg" });
    expect(entry.nutrients.alcohol).toBeUndefined();
  });

  it("supports alternate standard field names (energy, carbohydrates, fiber, sugar)", () => {
    const parsed = parseFoodEntriesResponse(
      [
        {
          id: "abc-1",
          entry_date: "2026-04-10T00:00:00.000Z",
          entry_time: "19:30",
          meal_type: "Dinner",
          food_name: "Pasta & wine",
          quantity: 1,
          serving_size: 2,
          energy: 600,
          carbohydrates: 80,
          fiber: 6,
          sugar: 4,
          alcohol_g: 24,
        },
      ],
      "UTC",
    );

    const entry = parsed.entries[0]!;
    expect(entry.externalId).toBe("sf:abc-1");
    expect(entry.mealType).toBe("dinner");
    expect(entry.nutrients.energy).toEqual({ amount: 300, unit: "kcal" });
    expect(entry.nutrients.carbohydrates).toEqual({ amount: 40, unit: "g" });
    expect(entry.nutrients.fiber).toEqual({ amount: 3, unit: "g" });
    expect(entry.nutrients.sugar).toEqual({ amount: 2, unit: "g" });
    expect(entry.nutrients.alcohol).toEqual({ amount: 12, unit: "g" });
  });

  it("skips and counts rows with zero, negative, or missing serving_size without guessing", () => {
    const parsed = parseFoodEntriesResponse(
      [
        {
          id: 1,
          entry_date: "2026-04-10",
          quantity: 100,
          serving_size: 0,
          calories: 250,
        },
        {
          id: 2,
          entry_date: "2026-04-10",
          quantity: 100,
          serving_size: null,
          calories: 250,
        },
        {
          id: 3,
          entry_date: "2026-04-10",
          quantity: 100,
          serving_size: -50,
          calories: 250,
        },
        {
          id: 4,
          entry_date: "2026-04-10",
          quantity: 100,
          serving_size: "invalid",
          calories: 250,
        },
        {
          id: 5,
          entry_date: "2026-04-10",
          quantity: 100,
          serving_size: 100,
          calories: 300,
        },
      ],
      "Europe/Berlin",
    );

    expect(parsed.skippedInvalidServing).toBe(4);
    expect(parsed.entries).toHaveLength(1);
    expect(parsed.entries[0]!.externalId).toBe("sf:5");
    // Unusable rows are still recorded in seenExternalIds so they are not
    // falsely treated as upstream deletions.
    expect(parsed.seenExternalIds).toEqual(
      new Set(["sf:1", "sf:2", "sf:3", "sf:4", "sf:5"]),
    );
  });

  it("interprets entry_time in the user's profile timezone and anchors null entry_time at 12:00 local", () => {
    const winter = parseFoodEntriesResponse(
      [
        {
          id: "w1",
          entry_date: "2026-01-15",
          entry_time: "08:30:00",
          quantity: 1,
          serving_size: 1,
          calories: 100,
        },
        {
          id: "w2",
          entry_date: "2026-01-15",
          entry_time: null,
          quantity: 1,
          serving_size: 1,
          calories: 100,
        },
      ],
      "Europe/Berlin",
    );
    // Europe/Berlin in January is UTC+1 (CET).
    expect(winter.entries[0]!.occurredAt.toISOString()).toBe(
      "2026-01-15T07:30:00.000Z",
    );
    expect(winter.entries[1]!.occurredAt.toISOString()).toBe(
      "2026-01-15T11:00:00.000Z",
    );

    const summer = parseFoodEntriesResponse(
      [
        {
          id: "s1",
          entry_date: "2026-07-15",
          entry_time: "08:30:00",
          quantity: 1,
          serving_size: 1,
          calories: 100,
        },
        {
          id: "s2",
          entry_date: "2026-07-15",
          entry_time: "",
          quantity: 1,
          serving_size: 1,
          calories: 100,
        },
      ],
      "Europe/Berlin",
    );
    // Europe/Berlin in July is UTC+2 (CEST).
    expect(summer.entries[0]!.occurredAt.toISOString()).toBe(
      "2026-07-15T06:30:00.000Z",
    );
    expect(summer.entries[1]!.occurredAt.toISOString()).toBe(
      "2026-07-15T10:00:00.000Z",
    );

    const ny = parseFoodEntriesResponse(
      [
        {
          id: "ny1",
          entry_date: "2026-07-15",
          entry_time: "09:00",
          quantity: 1,
          serving_size: 1,
          calories: 100,
        },
      ],
      "America/New_York",
    );
    // America/New_York in July is UTC-4 (EDT).
    expect(ny.entries[0]!.occurredAt.toISOString()).toBe(
      "2026-07-15T13:00:00.000Z",
    );
  });

  it("maps custom_nutrients only for exact known names with explicit known units", () => {
    const parsed = parseFoodEntriesResponse(
      [
        {
          id: "c1",
          entry_date: "2026-04-10",
          quantity: 200,
          serving_size: 100,
          calories: 200,
          custom_nutrients: {
            // Exact name + IU -> canonical ug (1000 IU = 25 ug, x2 = 50 ug)
            "Vitamin D": { value: 1000, unit: "IU" },
            // Exact name + g -> canonical mg (0.05 g = 50 mg, x2 = 100 mg)
            Magnesium: { amount: 0.05, unit: "g" },
            // Parenthesised unit on key: Zinc (mg) 4 * 2 = 8 mg
            "Zinc (mg)": 4,
            // Bare number without unit -> ignored
            "Vitamin B12": 2.4,
            // Unknown custom nutrient -> ignored
            "Green Tea Extract": { value: 150, unit: "mg" },
            // Incompatible unit -> ignored
            Selenium: { value: 50, unit: "kcal" },
            // Already populated standard field is not overwritten
            Calories: { value: 9999, unit: "kcal" },
          },
        },
        {
          id: "c2",
          entry_date: "2026-04-10",
          quantity: 100,
          serving_size: 100,
          custom_nutrients: [
            { name: "Vitamin B12", value: 2.4, unit: "mcg" },
            { name: "Unknown Stuff", value: 10, unit: "mg" },
          ],
        },
      ],
      "UTC",
    );

    const n1 = parsed.entries[0]!.nutrients;
    expect(n1.energy).toEqual({ amount: 400, unit: "kcal" });
    expect(n1.vitamin_d).toEqual({ amount: 50, unit: "ug" });
    expect(n1.magnesium).toEqual({ amount: 100, unit: "mg" });
    expect(n1.zinc).toEqual({ amount: 8, unit: "mg" });
    expect(n1.vitamin_b12).toBeUndefined();
    expect(n1.selenium).toBeUndefined();
    expect(Object.keys(n1).sort()).toEqual([
      "energy",
      "magnesium",
      "vitamin_d",
      "zinc",
    ]);

    const n2 = parsed.entries[1]!.nutrients;
    expect(n2.vitamin_b12).toEqual({ amount: 2.4, unit: "ug" });
    expect(Object.keys(n2)).toEqual(["vitamin_b12"]);
  });

  it("takes the unit of a bare custom amount from the account's nutrient list", () => {
    const parsed = parseFoodEntriesResponse(
      [
        {
          id: "u1",
          entry_date: "2026-04-10",
          quantity: 200,
          serving_size: 100,
          custom_nutrients: {
            Magnesium: 50,
            "Vitamin D": "5",
            "Folate (B9)": 100,
            Creatine: 5,
            Zinc: 4,
          },
        },
      ],
      "UTC",
      new Map([
        ["magnesium", "mg"],
        ["vitamin d", "µg"],
        ["folate (b9)", "µg"],
        ["creatine", "g"],
      ]),
    );
    // Creatine is not in the catalog; Zinc has no listed unit.
    expect(parsed.entries[0]!.nutrients).toEqual({
      magnesium: { amount: 100, unit: "mg" },
      vitamin_d: { amount: 10, unit: "ug" },
      folate: { amount: 200, unit: "ug" },
    });
  });

  it("counts a row with an unreadable time as seen, so its meal is not deleted", () => {
    const row = { quantity: 1, serving_size: 1, entry_date: "2026-04-10" };
    const parsed = parseFoodEntriesResponse(
      [
        { ...row, id: "ok" },
        { ...row, id: "odd", entry_time: "around noon" },
      ],
      "UTC",
    );
    expect(parsed.entries.map((e) => e.externalId)).toEqual(["sf:ok"]);
    expect(parsed.seenExternalIds).toEqual(new Set(["sf:ok", "sf:odd"]));
  });

  it("refuses non-array payloads and structurally broken arrays", () => {
    for (const bad of [
      null,
      { entries: [] },
      "[]",
      42,
      ["not-an-object"],
      [{ foo: "bar" }],
    ]) {
      expect(() => parseFoodEntriesResponse(bad, "UTC")).toThrow(
        SparkyFitnessApiError,
      );
      try {
        parseFoodEntriesResponse(bad, "UTC");
      } catch (err) {
        expect((err as SparkyFitnessApiError).kind).toBe("invalid_payload");
      }
    }
  });
});

describe("parseWaterIntakeResponse", () => {
  it("parses ml fields, handles null/0, and converts explicit units", () => {
    expect(parseWaterIntakeResponse(null)).toBe(0);
    expect(parseWaterIntakeResponse({ water_ml: null })).toBe(0);
    expect(parseWaterIntakeResponse({ water_ml: 0 })).toBe(0);
    expect(parseWaterIntakeResponse({ water_ml: 1750, extra: "ok" })).toBe(
      1750,
    );
    expect(parseWaterIntakeResponse({ water_intake_ml: "2150.5" })).toBe(
      2150.5,
    );
    expect(parseWaterIntakeResponse({ amount: 1.5, unit: "l" })).toBe(1500);
  });

  it("refuses malformed water payloads instead of returning zero", () => {
    for (const bad of [
      "1500",
      [1500],
      {},
      { unrelated: 500 },
      { water_ml: -100 },
      { water_ml: "NaN" },
      { amount: 500, unit: "buckets" },
      { amount: 500, unit: "mg" },
    ]) {
      expect(() => parseWaterIntakeResponse(bad)).toThrow(
        SparkyFitnessApiError,
      );
    }
  });
});

describe("SparkyFitness HTTP transport and private origin policy", () => {
  it("sends X-API-Key and requirePublicHost: true for public hosts", async () => {
    safeFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res = await fetchFoodEntriesRange(
      { baseUrl: "https://sparky.example.com/app", apiKey: "sf-key-123" },
      "2026-04-01",
      "2026-04-10",
      "Europe/Berlin",
    );

    expect(res.entries).toEqual([]);
    expect(safeFetchMock).toHaveBeenCalledWith(
      "https://sparky.example.com/app/api/food-entries/range/2026-04-01/2026-04-10",
      expect.objectContaining({
        method: "GET",
        headers: expect.objectContaining({ "X-API-Key": "sf-key-123" }),
      }),
      expect.objectContaining({ requirePublicHost: true }),
    );
  });

  it("refuses unapproved private origins before making any network call", async () => {
    await expect(
      fetchFoodEntriesRange(
        { baseUrl: "http://192.168.1.20:8080", apiKey: "sf-key-123" },
        "2026-04-01",
        "2026-04-10",
        "Europe/Berlin",
      ),
    ).rejects.toMatchObject({
      name: "SparkyFitnessPolicyError",
      reasonCode: "private_origin_not_approved",
    });
    expect(safeFetchMock).not.toHaveBeenCalled();
  });

  it("pins exact operator-approved private origins via operatorApprovedPrivateOrigin", async () => {
    process.env.SPARKYFITNESS_PRIVATE_ORIGINS = "http://192.168.1.20:8080";
    safeFetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ water_ml: 2000 }), { status: 200 }),
    );

    const ml = await fetchWaterIntakeDay(
      { baseUrl: "http://192.168.1.20:8080", apiKey: "sf-key-123" },
      "2026-04-10",
    );

    expect(ml).toBe(2000);
    expect(safeFetchMock).toHaveBeenCalledWith(
      "http://192.168.1.20:8080/api/v2/measurements/water-intake/2026-04-10",
      expect.anything(),
      expect.objectContaining({
        requirePublicHost: false,
        operatorApprovedPrivateOrigin: "http://192.168.1.20:8080",
      }),
    );
  });

  it("maps SafeFetchError private_host (DNS rebind) to SparkyFitnessPolicyError", async () => {
    safeFetchMock.mockRejectedValueOnce(
      new SafeFetchError("resolved to private IP", "private_host"),
    );

    await expect(
      fetchFoodEntriesRange(
        { baseUrl: "https://rebind.example.com", apiKey: "sf-key-123" },
        "2026-04-01",
        "2026-04-10",
        "UTC",
      ),
    ).rejects.toBeInstanceOf(SparkyFitnessPolicyError);
  });

  it("rejects oversized and non-JSON responses", async () => {
    safeFetchMock.mockResolvedValueOnce(
      new Response("x", {
        status: 200,
        headers: {
          "content-length": String(SPARKYFITNESS_MAX_BODY_BYTES + 1),
        },
      }),
    );
    await expect(
      fetchFoodEntriesRange(
        { baseUrl: "https://sparky.example.com", apiKey: "sf-key-123" },
        "2026-04-01",
        "2026-04-10",
        "UTC",
      ),
    ).rejects.toMatchObject({ kind: "oversized" });

    safeFetchMock.mockResolvedValueOnce(
      new Response("<html>error</html>", { status: 200 }),
    );
    await expect(
      fetchFoodEntriesRange(
        { baseUrl: "https://sparky.example.com", apiKey: "sf-key-123" },
        "2026-04-01",
        "2026-04-10",
        "UTC",
      ),
    ).rejects.toMatchObject({ kind: "invalid_json" });
  });

  it("reads custom nutrient units, takes 404 as none and refuses a non-list", async () => {
    const conn = { baseUrl: "https://sparky.example.com", apiKey: "k" };
    const answer = (body: unknown, status = 200) =>
      safeFetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify(body), { status }),
      );

    answer([{ id: "1", name: " Vitamin  D ", unit: "µg" }, { name: "Odd" }]);
    await expect(fetchCustomNutrientUnits(conn)).resolves.toEqual(
      new Map([["vitamin d", "µg"]]),
    );
    expect(safeFetchMock.mock.lastCall?.[0]).toBe(
      "https://sparky.example.com/api/custom-nutrients",
    );

    answer({ error: "gone" }, 404);
    await expect(fetchCustomNutrientUnits(conn)).resolves.toEqual(new Map());

    answer({ items: [] });
    await expect(fetchCustomNutrientUnits(conn)).rejects.toMatchObject({
      kind: "invalid_payload",
    });
  });

  it("returns null on HTTP 404 for water-intake and throws on 500", async () => {
    safeFetchMock.mockResolvedValueOnce(
      new Response("Not found", { status: 404 }),
    );
    await expect(
      fetchWaterIntakeDay(
        { baseUrl: "https://sparky.example.com", apiKey: "sf-key-123" },
        "2026-04-10",
      ),
    ).resolves.toBeNull();

    safeFetchMock.mockResolvedValueOnce(new Response("Boom", { status: 500 }));
    await expect(
      fetchWaterIntakeDay(
        { baseUrl: "https://sparky.example.com", apiKey: "sf-key-123" },
        "2026-04-10",
      ),
    ).rejects.toMatchObject({ status: 500, kind: "http" });
  });
});
