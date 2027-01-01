/**
 * A number without a unit shortly after its marker's changed (#1785): when the
 * window is open, what is stored, and how the shared resolver shows it. The
 * routes and the readers are in `tests/integration/marker-unit-unstated.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { labResultFixture } from "./fixtures";
import { readingKeys } from "../reading-keys";
import { labValueOnMarkerScale, resolveLabReading } from "../serialise";
import { convertLabValue } from "../unit-conversion/convert";
import { unitMovedRecently, unitToStore } from "../unit-moved";

const DAY = 86_400_000;
const NOW = new Date("2027-01-31T08:00:00.000Z");
const glucose = {
  id: "bm-blood",
  name: "Glucose",
  unit: "mmol/L",
  lowerBound: 3.9,
  upperBound: 5.5,
  panel: null,
  analyteKey: "fasting-glucose",
  unitChangedAt: new Date("2026-12-01T08:00:00.000Z"),
};

const client = (unitChangedAt: Date | null) =>
  ({
    biomarker: { findUnique: async () => ({ unitChangedAt }) },
  }) as unknown as Parameters<typeof unitToStore>[0];
const store = (
  reading: { valueText?: string | null; unit?: string | null },
  changed: Date | null = new Date(),
  unit = "mmol/L",
) => unitToStore(client(changed), reading, { id: "bm-blood", unit });

describe("unitMovedRecently", () => {
  it("holds for thirty days", () => {
    const ago = (ms: number) => new Date(NOW.getTime() - ms);
    expect(unitMovedRecently(null, NOW)).toBe(false);
    expect(unitMovedRecently(ago(0), NOW)).toBe(true);
    expect(unitMovedRecently(ago(30 * DAY - 1), NOW)).toBe(true);
    expect(unitMovedRecently(ago(30 * DAY), NOW)).toBe(false);
  });
});

describe("unitToStore", () => {
  it("names no unit for a number or a bound that names none", async () => {
    expect(await store({})).toBe("");
    expect(await store({ unit: " " })).toBe("");
    expect(await store({ valueText: "<104" })).toBe("");
  });

  it("is the marker's for everything else", async () => {
    expect(await store({ unit: "mg/dL" })).toBe("mmol/L");
    expect(await store({ valueText: "negative" })).toBe("mmol/L");
    expect(await store({}, null)).toBe("mmol/L");
    expect(await store({ valueText: "<104", unit: "mg/dL" })).toBe("mg/dL");
    expect(await store({}, new Date(), "")).toBe("");
  });
});

describe("a reading stored without its unit", () => {
  const number = labResultFixture({ value: 104, unit: "" });

  it("is shown bare and off the marker's scale", () => {
    expect(resolveLabReading(number, glucose)).toMatchObject({
      value: 104,
      unit: "",
      rangeStatus: "unknown",
      catalogReferenceHigh: null,
      onMarkerScale: false,
    });
    const bound = labResultFixture({
      value: null,
      valueText: "<104",
      unit: "",
    });
    expect(resolveLabReading(bound, glucose)).toMatchObject({
      valueText: "<104",
      unit: "",
      onMarkerScale: false,
    });
    const word = { ...bound, valueText: "negative" };
    expect(resolveLabReading(word, glucose)).toMatchObject({
      unit: "mmol/L",
      onMarkerScale: true,
    });
  });

  it("converts into nothing", () => {
    expect(labValueOnMarkerScale(104, "", glucose)).toBeNull();
    for (const to of ["mg/dL", "mmol/L", "%", "10^3/µL"]) {
      expect(
        convertLabValue({
          analyteKey: "fasting-glucose",
          value: 104,
          from: "",
          to,
        }).ok,
      ).toBe(false);
    }
  });

  it("is no duplicate of the same figure in a known unit", () => {
    const at = new Date("2026-12-20T08:00:00.000Z");
    const held = (row: Parameters<typeof labResultFixture>[0]) =>
      readingKeys(
        { ...labResultFixture({ takenAt: at, ...row }), biomarker: glucose },
        "UTC",
      );
    const incoming = {
      biomarkerId: "bm-blood",
      analyte: "Glucose",
      takenAt: at,
      sourceValue: 104,
      sourceUnit: "mg/dL",
    };
    const number104 = readingKeys(
      { ...incoming, value: 104, valueText: null },
      "UTC",
    );
    const bound104 = readingKeys(
      { ...incoming, value: null, valueText: "<104", sourceValue: null },
      "UTC",
    );
    const overlap = (a: string[], b: string[]) => a.some((k) => b.includes(k));
    expect(overlap(held({ value: 104, unit: "mmol/L" }), number104)).toBe(true);
    expect(overlap(held({ value: 104, unit: "" }), number104)).toBe(false);
    expect(
      overlap(held({ value: null, valueText: "<104", unit: "" }), bound104),
    ).toBe(false);
  });
});
