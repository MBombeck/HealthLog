/**
 * What a weigh-in the phone posts becomes. The bodies have the shape
 * openScale-sync 0.6.5 sends (`WebhookSync.kt`): weight, fat, water and
 * muscle at the top, every value again in `values` with its key and unit.
 */
import { describe, expect, it } from "vitest";

import { readOpenscaleRow } from "@/lib/import/openscale-csv";
import { openscaleLayout } from "@/lib/import/openscale-layout";
import { openscaleWeighInSchema } from "@/lib/validations/openscale-webhook";

import { readWeighIn } from "../weigh-in";

const TZ = "Europe/Berlin";
const NOW = new Date("2026-12-01T12:00:00Z");

const value = (key: string, unit: string, v: number) => ({
  key,
  name: key,
  unit,
  isDerived: false,
  value: v,
});

const WEIGH_IN = {
  id: 17,
  userId: 1,
  username: "Test",
  date: "2025-03-01T06:12:34.567Z",
  weight: 80,
  body_fat: 22.4,
  water: 55.2,
  muscle: 41.3,
  values: [
    value("weight", "kg", 80),
    value("body_fat", "%", 22.4),
    value("water", "%", 55.2),
    value("muscle", "%", 41.3),
    value("bone", "kg", 3.1),
    value("lbm", "kg", 62.1),
    value("bmi", "", 24.6),
    value("visceral_fat", "", 9),
    value("waist", "cm", 92),
    value("whtr", "", 0.5134),
    value("heart_rate", "/min", 64),
    value("bmr", "kcal", 1700),
    value("hips", "cm", 100),
    value("vendor_impedance", "Ohm", 500),
    { key: "comment", name: "comment", unit: "", isDerived: false, text: "x" },
  ],
};

const read = (body: object, tz = TZ) =>
  readWeighIn(openscaleWeighInSchema.parse(body), { tz, now: NOW });
const byType = (r: ReturnType<typeof read>) =>
  Object.fromEntries(r.values.map((v) => [v.type, v.value]));

describe("a weigh-in from openScale-sync", () => {
  it("becomes one value per metric HealthLog keeps", () => {
    const r = read(WEIGH_IN);
    expect(byType(r)).toEqual({
      WEIGHT: 80,
      BODY_FAT: 22.4,
      TOTAL_BODY_WATER: 44.16,
      MUSCLE_MASS: 33.04,
      BONE_MASS: 3.1,
      LEAN_BODY_MASS: 62.1,
      BODY_MASS_INDEX: 24.6,
      VISCERAL_FAT: 9,
      WAIST_CIRCUMFERENCE: 92,
      WAIST_TO_HEIGHT: 0.5134,
      PULSE: 64,
    });
    expect(r.skipped).toEqual({});
    expect(r.measuredAt.toISOString()).toBe("2025-03-01T06:12:34.567Z");
  });

  it("has the ids and values the CSV export of the same weigh-in has", () => {
    const layout = openscaleLayout([
      "DATE",
      "TIME",
      "WEIGHT",
      "BODY_FAT",
      "WATER",
      "MUSCLE",
      "BONE",
      "LBM",
      "VISCERAL_FAT",
    ])!;
    const csv = readOpenscaleRow(
      {
        line: 2,
        fields: [
          "2025-03-01",
          "07:12:34.567",
          "80.0",
          "22.4",
          "55.2",
          "41.3",
          "3.1",
          "62.1",
          "9",
        ],
      },
      layout,
      { timezone: TZ, now: NOW },
    );
    const live = new Map(
      read(WEIGH_IN).values.map((v) => [v.externalId, v.value]),
    );
    expect(csv.values).toHaveLength(7);
    for (const v of csv.values) expect(live.get(v.externalId)).toBe(v.value);
  });

  it("rounds the float noise of the phone away", () => {
    const r = read({
      ...WEIGH_IN,
      weight: 80.30000305175781,
      water: 55.20000076293945,
      values: undefined,
    });
    expect(byType(r)).toMatchObject({ WEIGHT: 80.3, TOTAL_BODY_WATER: 44.33 });
  });

  it("takes a weight alone, and no stand-in zero of an older app", () => {
    const r = read({
      userId: 1,
      date: WEIGH_IN.date,
      weight: 70,
      body_fat: 0,
      water: 0,
      muscle: 0,
    });
    expect(byType(r)).toEqual({ WEIGHT: 70 });
    // Not a refused value: openScale never had one.
    expect(r.skipped).toEqual({});
    expect([...r.named]).toEqual(["WEIGHT"]);
  });

  it("skips a value outside its range and keeps the rest", () => {
    const r = read({ ...WEIGH_IN, values: [value("bone", "kg", 90)] });
    expect(byType(r)).not.toHaveProperty("BONE_MASS");
    expect(byType(r)).toHaveProperty("WEIGHT", 80);
    expect(r.skipped).toEqual({ out_of_range: 1 });
    // Named, so an update does not read it as cleared.
    expect(r.named.has("BONE_MASS")).toBe(true);
  });

  it("does not read a percentage as kilograms", () => {
    const r = read({ ...WEIGH_IN, values: [value("lbm", "%", 77)] });
    expect(byType(r)).not.toHaveProperty("LEAN_BODY_MASS");
    expect(r.skipped).toEqual({ unknown_unit: 1 });
  });

  it("refuses a weigh-in from the future, and allows a fast clock", () => {
    const at = (ms: number) =>
      read({ ...WEIGH_IN, date: new Date(NOW.getTime() + ms).toISOString() });
    expect(at(60_000).values.length).toBeGreaterThan(0);
    expect(at(86_400_000).values).toEqual([]);
    expect(at(86_400_000).skipped).toEqual({ future_date: 1 });
  });

  it("keeps the two passes of a repeated hour apart", () => {
    const id = (date: string) =>
      read({ userId: 1, date, weight: 70 }).values[0]!.externalId;
    const first = id("2025-10-26T00:30:00.000Z");
    const second = id("2025-10-26T01:30:00.000Z");
    expect(first).toBe("openscale:WEIGHT:2025-10-26T02:30:00");
    expect(second).not.toBe(first);
  });
});
