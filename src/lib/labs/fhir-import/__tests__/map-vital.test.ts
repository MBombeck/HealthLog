import { describe, expect, it } from "vitest";

import { mapFhirVitalRecord } from "../map-vital";

const NOW = new Date("2026-06-01T10:00:00Z");
const TZ = "Europe/Berlin";
const LOINC = "http://loinc.org";
const coded = (...codes: string[]) => ({
  coding: codes.map((code) => ({ system: LOINC, code })),
});

function vital(extra: Record<string, unknown> = {}) {
  return {
    resourceType: "Observation",
    id: "obs-1",
    status: "final",
    category: [{ coding: [{ code: "vital-signs" }] }],
    code: coded("29463-7"),
    effectiveDateTime: "2026-03-02T08:00:00+01:00",
    valueQuantity: { value: 80, unit: "kg", code: "kg" },
    ...extra,
  };
}

function pressure(sys: unknown, dia: unknown, extra = {}) {
  return vital({
    code: coded("85354-9"),
    valueQuantity: undefined,
    component: [
      { code: coded("8480-6"), valueQuantity: sys },
      { code: coded("8462-4"), valueQuantity: dia },
    ],
    ...extra,
  });
}

function map(resource: unknown, extra = {}) {
  return mapFhirVitalRecord(
    {
      resource,
      identifier: "obs-1",
      sourceURL: "https://fhir.example-clinic.test/R4/",
      ...extra,
    },
    { now: NOW, tz: TZ },
  );
}

/** `[type, value]` of each reading, or the reason there is none. */
function read(resource: unknown) {
  const mapped = map(resource);
  if (mapped.kind === "readings") {
    return mapped.rows.map((r) => [r.type, r.value]);
  }
  return mapped.kind === "skip" ? mapped.reason : mapped.kind;
}

describe("mapFhirVitalRecord", () => {
  it("reads a blood pressure panel as one reading in two halves", () => {
    const mapped = map(
      pressure({ value: 128, code: "mm[Hg]" }, { value: 82, code: "mm[Hg]" }),
    );
    expect(mapped).toMatchObject({
      kind: "readings",
      stated: "2026-03-02T07:00:00.000Z",
      rows: [
        { type: "BLOOD_PRESSURE_SYS", value: 128 },
        { type: "BLOOD_PRESSURE_DIA", value: 82 },
      ],
    });
    if (mapped.kind !== "readings") return;
    const [sys, dia] = mapped.rows;
    expect(sys!.externalId).toMatch(/^fhirv:[0-9a-f]{40}:BLOOD_PRESSURE_SYS$/);
    expect(dia!.externalId.split(":")[1]).toBe(sys!.externalId.split(":")[1]);
  });

  it("refuses half a panel and names a panel that only points at members", () => {
    expect(read(pressure({ value: 128, code: "mm[Hg]" }, undefined))).toBe(
      "no_value",
    );
    expect(
      read(
        vital({
          code: coded("85354-9"),
          valueQuantity: undefined,
          hasMember: [{ reference: "Observation/a" }],
        }),
      ),
    ).toBe("panel_header");
  });

  it.each([
    [
      "kPa",
      pressure({ value: 16, unit: "kPa" }, { value: 10, unit: "kPa" }),
      [
        ["BLOOD_PRESSURE_SYS", 120.01],
        ["BLOOD_PRESSURE_DIA", 75.01],
      ],
    ],
    [
      "pounds",
      vital({ valueQuantity: { value: 160, unit: "lb" } }),
      [["WEIGHT", 72.57]],
    ],
    [
      "ounces",
      vital({ valueQuantity: { value: 120, code: "[oz_av]" } }),
      [["WEIGHT", 3.4]],
    ],
    [
      "Fahrenheit",
      vital({
        code: coded("8310-5"),
        valueQuantity: { value: 98.6, unit: "degF" },
      }),
      [["BODY_TEMPERATURE", 37]],
    ],
    [
      "an oral temperature",
      vital({
        code: coded("8331-1"),
        valueQuantity: { value: 36.8, code: "Cel" },
      }),
      [["BODY_TEMPERATURE", 36.8]],
    ],
    [
      "heart rate",
      vital({
        code: coded("8867-4"),
        valueQuantity: { value: 72, code: "/min" },
      }),
      [["PULSE", 72]],
    ],
    [
      "SpO2 under two codes",
      vital({
        code: coded("2708-6", "59408-5"),
        valueQuantity: { value: 97, code: "%" },
      }),
      [["OXYGEN_SATURATION", 97]],
    ],
    [
      "respiratory rate",
      vital({
        code: coded("9279-1"),
        valueQuantity: { value: 14, unit: "breaths/min" },
      }),
      [["RESPIRATORY_RATE", 14]],
    ],
  ])("reads %s", (_name, resource, expected) => {
    expect(read(resource)).toEqual(expected);
  });

  it("reads a height in inches as centimetres for the profile", () => {
    expect(
      map(
        vital({
          code: coded("8302-2"),
          valueQuantity: { value: 70, code: "[in_i]" },
        }),
      ),
    ).toMatchObject({ kind: "height", heightCm: 177.8 });
  });

  it.each([
    [
      "a unit it does not know",
      vital({ valueQuantity: { value: 11, unit: "stone" } }),
      "unit_mismatch",
    ],
    ["no unit", vital({ valueQuantity: { value: 80 } }), "unit_mismatch"],
    [
      "a code that contradicts the unit",
      vital({ valueQuantity: { value: 160, code: "kg", unit: "lb" } }),
      "unit_mismatch",
    ],
    [
      "a code it does not know beside a unit it does",
      vital({ valueQuantity: { value: 11, code: "[stone_av]", unit: "kg" } }),
      "unit_mismatch",
    ],
    [
      "a pressure whose halves changed places",
      pressure({ value: 80, code: "mm[Hg]" }, { value: 120, code: "mm[Hg]" }),
      "out_of_range",
    ],
    [
      "a panel with two systolic values",
      vital({
        code: coded("85354-9"),
        valueQuantity: undefined,
        component: [120, 130].map((value) => ({
          code: coded("8480-6"),
          valueQuantity: { value, code: "mm[Hg]" },
        })),
      }),
      "unsupported_value",
    ],
    [
      "a bound",
      vital({ valueQuantity: { value: 80, unit: "kg", comparator: "<" } }),
      "unsupported_value",
    ],
    [
      "a bound in a panel",
      pressure(
        { value: 128, unit: "mmHg", comparator: ">" },
        { value: 80, unit: "mmHg" },
      ),
      "unsupported_value",
    ],
    [
      "a computed BMI",
      vital({
        code: coded("39156-5"),
        valueQuantity: { value: 24, code: "kg/m2" },
      }),
      "computed_value",
    ],
    [
      "a vital it has no place for",
      vital({ code: coded("8287-5") }),
      "unsupported_vital",
    ],
    [
      "a code of another system",
      vital({ code: { coding: [{ system: "urn:x", code: "29463-7" }] } }),
      "unsupported_vital",
    ],
    [
      "an impossible value",
      vital({ valueQuantity: { value: 4000, unit: "kg" } }),
      "out_of_range",
    ],
    ["a preliminary one", vital({ status: "preliminary" }), "not_final"],
    ["no status", vital({ status: undefined }), "not_final"],
    [
      "no value",
      vital({ valueQuantity: undefined, dataAbsentReason: {} }),
      "no_value",
    ],
    ["no date", vital({ effectiveDateTime: undefined }), "no_date"],
    ["a month alone", vital({ effectiveDateTime: "2026-03" }), "invalid_date"],
    [
      "a day the calendar lacks",
      vital({ effectiveDateTime: "2026-02-30" }),
      "invalid_date",
    ],
    [
      "a year with an issue time",
      vital({ effectiveDateTime: "2019", issued: "2026-03-02T09:00:00Z" }),
      "invalid_date",
    ],
    [
      "a timing with an issue time",
      vital({
        effectiveDateTime: undefined,
        effectiveTiming: { event: [] },
        issued: "2026-03-02T09:00:00Z",
      }),
      "invalid_date",
    ],
    ["a day ahead", vital({ effectiveDateTime: "2026-06-02" }), "future_date"],
    ["another resource", { resourceType: "Condition" }, "not_observation"],
    ["nothing", null, "not_observation"],
  ])("skips %s", (_name, resource, reason) => {
    expect(read(resource)).toBe(reason);
  });

  it.each(["entered-in-error", "cancelled"])(
    "knows %s as withdrawn",
    (status) => {
      const mapped = map(vital({ status, code: undefined }));
      expect(mapped.kind).toBe("withdrawn");
      if (mapped.kind !== "withdrawn") return;
      const kept = map(vital());
      if (kept.kind !== "readings") throw new Error("expected a reading");
      expect(mapped.externalIds).toContain(kept.rows[0]!.externalId);
    },
  );

  it("takes the start of a period, its end alone, and never the issue time", () => {
    const at = (extra: Record<string, unknown>) => {
      const mapped = map(vital({ effectiveDateTime: undefined, ...extra }));
      return mapped.kind === "readings" ? mapped.at.toISOString() : mapped;
    };
    expect(
      at({
        effectivePeriod: {
          start: "2026-03-02T08:00:00Z",
          end: "2026-03-02T09:00:00Z",
        },
      }),
    ).toBe("2026-03-02T08:00:00.000Z");
    // A period that names only its end was over then, whenever it was issued.
    expect(
      at({
        effectivePeriod: { end: "2026-03-02T09:00:00Z" },
        issued: "2026-05-02T09:00:00Z",
      }),
    ).toBe("2026-03-02T09:00:00.000Z");
    expect(at({ issued: "2026-03-02T09:00:00Z" })).toEqual({
      kind: "skip",
      reason: "no_date",
    });
  });

  it("reads a time without an offset on the person's clock", () => {
    // What it states is its own text, the same on any clock.
    expect(
      map(vital({ effectiveDateTime: "2026-03-02T08:00:00" })),
    ).toMatchObject({
      at: new Date("2026-03-02T07:00:00Z"),
      stated: "2026-03-02T08:00:00",
    });
  });

  it("keeps a day without a time, today's as well, and never in the future", () => {
    expect(map(vital({ effectiveDateTime: "2026-03-02" }))).toMatchObject({
      stated: "2026-03-02",
      at: new Date("2026-03-02T11:00:00Z"),
    });
    expect(map(vital({ effectiveDateTime: "2026-06-01" }))).toMatchObject({
      stated: "2026-06-01",
      at: NOW,
    });
  });

  it("knows which version of a record it holds", () => {
    expect(
      map(vital({ meta: { lastUpdated: "2026-03-03T08:00:00+01:00" } })),
    ).toMatchObject({ version: "2026-03-03T07:00:00.000Z" });
    expect(map(vital({ issued: "2026-03-02T09:00:00Z" }))).toMatchObject({
      version: "2026-03-02T09:00:00.000Z",
    });
    expect(map(vital())).toMatchObject({ version: null });
  });

  it("keeps two institutions with the same id apart", () => {
    const id = (sourceURL: string) => {
      const mapped = map(vital(), { sourceURL });
      return mapped.kind === "readings" && mapped.rows[0]!.externalId;
    };
    expect(id("https://a.test/R4")).not.toBe(id("https://b.test/R4"));
    expect(id("https://a.test/R4")).toBe(id("https://A.test/R4/"));
  });
});
