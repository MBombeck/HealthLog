import { describe, expect, it } from "vitest";

import { checkMarkerUnits } from "../biomarker-units";

describe("checkMarkerUnits (#1785)", () => {
  it("keeps the units as written, trimmed", () => {
    expect(
      checkMarkerUnits("10^3/µL", [{ unit: " mil/mm3 ", factor: 1000 }]),
    ).toEqual({ ok: true, units: [{ unit: "mil/mm3", factor: 1000 }] });
  });

  it("refuses a factor on a marker without a unit to point into", () => {
    expect(checkMarkerUnits("", [{ unit: "mil/mm3", factor: 1 }])).toEqual({
      ok: false,
      reason: "marker_unit_unset",
    });
  });

  it("refuses the marker's own unit, spelling aside", () => {
    expect(
      checkMarkerUnits("mg/dL", [{ unit: "mg/dl", factor: 1 }]),
    ).toMatchObject({
      ok: false,
      reason: "same_as_marker_unit",
      unit: "mg/dl",
    });
  });

  it("refuses one unit listed twice", () => {
    expect(
      checkMarkerUnits("10^3/µL", [
        { unit: "mil/mm3", factor: 1000 },
        { unit: "mil / mm3", factor: 1 },
      ]),
    ).toMatchObject({ ok: false, reason: "duplicate" });
  });

  it("takes an empty set on any marker", () => {
    expect(checkMarkerUnits("", [])).toEqual({ ok: true, units: [] });
  });
});
