/**
 * Every key on `GET /api/version` `features` is a documented constant from
 * `server-features.ts`, and the route publishes exactly that list.
 */
import { describe, expect, it } from "vitest";

import { SERVER_FEATURES, SERVER_FEATURE_DOCS } from "../server-features";
import { GET } from "@/app/api/version/route";
import { dayResponseSchema } from "@/lib/day/wire-schemas";
import { publishedDateFormat } from "@/lib/format-locale";
import { APPLE_HEALTH_TYPE_MAP } from "@/lib/measurements/apple-health-mapping";
import { updateBiomarkerSchema } from "@/lib/validations/biomarkers";
import { updateIntakeEventSchema } from "@/lib/validations/medication";
import { nutrientBatchSchema } from "@/lib/validations/nutrients";
import { NUTRIENT_CATALOG } from "@/lib/nutrients/catalog";
import { moduleListLayoutPutSchema } from "@/lib/validations/settings-prefs";
import { vaccinationUpdateSchema } from "@/lib/validations/vaccinations";
import { createWorkoutSchema } from "@/lib/validations/workout";
import { openApiPaths } from "@/lib/openapi/routes";

describe("server features", () => {
  it("keys are unique, dotted and lower case", () => {
    expect(new Set(SERVER_FEATURES).size).toBe(SERVER_FEATURES.length);
    for (const key of SERVER_FEATURES) {
      expect(key).toMatch(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/);
    }
  });

  it("every key is documented, and every document has its key", () => {
    expect(Object.keys(SERVER_FEATURE_DOCS).sort()).toEqual(
      [...SERVER_FEATURES].sort(),
    );
    for (const key of SERVER_FEATURES) {
      expect(SERVER_FEATURE_DOCS[key].length).toBeGreaterThan(10);
    }
  });

  it("GET /api/version publishes exactly the list", async () => {
    const res = await (GET as unknown as () => Promise<Response>)();
    const body = (await res.json()) as { data: { features: string[] } };
    expect(body.data.features).toEqual([...SERVER_FEATURES]);
  });
});

/**
 * Behaviours of 1.51 that add no path, so no guard ties their key to
 * anything. Each case is what a client relies on once it sees the key.
 */
describe("keys of 1.51 without a path of their own", () => {
  const promises: Partial<
    Record<(typeof SERVER_FEATURES)[number], () => void>
  > = {
    "day.weather": () =>
      expect(dayResponseSchema.shape).toHaveProperty("weather"),
    "profile.date-format-slashes": () => {
      expect(publishedDateFormat("DMY_SLASH")).toEqual({
        dateFormat: "DMY",
        dateFormatExact: "DMY_SLASH",
      });
    },
    "workouts.surfing-climbing": () => {
      for (const sportType of ["surfing", "climbing"]) {
        expect(
          createWorkoutSchema.parse({
            sportType,
            startedAt: "2026-12-01T09:00:00Z",
            endedAt: "2026-12-01T10:00:00Z",
          }).sportType,
        ).toBe(sportType);
      }
    },
    "vaccinations.lot-expiry": () =>
      expect(
        vaccinationUpdateSchema("UTC").parse({ lotExpiresOn: "2026-01-31" }),
      ).toMatchObject({ lotExpiresOn: "2026-01-31" }),
    // Before it, a synced workout was refused with a 409.
    "workouts.delete-any-source": () =>
      expect(
        Object.keys(
          openApiPaths["/api/workouts/{id}"]?.delete?.responses ?? {},
        ),
      ).toEqual(expect.not.arrayContaining(["409"])),
    "workouts.healthkit-activity-type": () =>
      expect(createWorkoutSchema.shape).toHaveProperty("healthKitActivityType"),
    "apple-health.wheelchair": () => {
      expect(
        APPLE_HEALTH_TYPE_MAP.HKQuantityTypeIdentifierPushCount,
      ).toMatchObject({ measurementType: "WHEELCHAIR_PUSHES" });
      expect(
        APPLE_HEALTH_TYPE_MAP.HKQuantityTypeIdentifierDistanceWheelchair,
      ).toMatchObject({ measurementType: "WHEELCHAIR_DISTANCE" });
    },
    "profile.week-start": () =>
      expect(
        openApiPaths["/api/user/profile"]?.patch?.requestBody?.content?.[
          "application/json"
        ]?.schema,
      ).toHaveProperty("shape.weekStart"),
    "settings.vaccinations-group-by": () =>
      expect(
        moduleListLayoutPutSchema.safeParse({
          version: 1,
          list: "vaccinations",
          groupBy: "none",
        }).success,
      ).toBe(true),
    "labs.marker-units": () =>
      expect(
        updateBiomarkerSchema.parse({
          units: [{ unit: "mil/mm3", factor: 1 }],
        }),
      ).toEqual({ units: [{ unit: "mil/mm3", factor: 1 }] }),
    "medication.intake-edit-dose": () =>
      expect(updateIntakeEventSchema.parse({ doseTaken: null })).toEqual({
        doseTaken: null,
      }),
    "nutrients.meal-codes": () => {
      for (const [nutrient, unit] of [
        ["chloride", "mg"],
        ["folic_acid", "ug"],
        ["trans_fat", "g"],
        ["unsaturated_fat", "g"],
        ["energy_from_fat", "kcal"],
        ["choline", "mg"],
        ["silicon", "mg"],
      ] as const) {
        const day = { day: "2026-12-01", nutrient, unit, amount: 1 };
        expect(nutrientBatchSchema.safeParse({ entries: [day] }).success).toBe(
          true,
        );
        expect(NUTRIENT_CATALOG[nutrient].unit).toBe(unit);
      }
    },
  };

  it.each(Object.entries(promises))("%s", (key, holds) => {
    expect(SERVER_FEATURES).toContain(key);
    holds();
  });
});
