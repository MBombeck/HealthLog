/**
 * A reading stored in another unit than its marker's is shown the same way on
 * every surface: converted into the marker's unit when the pair converts, in
 * its own unit and without the marker's band when it does not. Never the
 * stored figure beside the marker's unit, never that figure judged against
 * the marker's band. All data invented.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import {
  resolveLabReading,
  serialiseLabResult,
  serialiseLabResultDetail,
  type LabRow,
  type ResolvedBiomarker,
} from "../serialise";
import { shapeLabSeries } from "@/lib/timeline/lab-series";

const GLUCOSE: ResolvedBiomarker & { analyteKey: string } = {
  id: "bm_glu",
  name: "Fasting glucose",
  unit: "mg/dL",
  lowerBound: 70,
  upperBound: 99,
  panel: "Metabolic",
  analyteKey: "fasting-glucose",
  unitChangedAt: null,
};

function row(overrides: Partial<LabRow> = {}): LabRow {
  return {
    id: "lr_1",
    panel: null,
    analyte: "Glucose",
    value: 5,
    valueText: null,
    // An older reading, linked under another unit than the marker's.
    unit: "mmol/L",
    referenceLow: null,
    referenceHigh: null,
    sourceReferenceLow: null,
    sourceReferenceHigh: null,
    sourceReferenceText: null,
    sourceValue: null,
    sourceUnit: null,
    takenAt: new Date("2026-03-02T08:00:00.000Z"),
    source: "MANUAL",
    biomarkerId: GLUCOSE.id,
    noteEncrypted: null,
    createdAt: new Date("2026-03-02T08:00:00.000Z"),
    updatedAt: new Date("2026-03-02T08:00:00.000Z"),
    ...overrides,
  };
}

const WINDOW = { from: "2026-01-01", to: "2026-12-31", tz: "UTC" };

describe("a reading in a unit that converts into its marker's", () => {
  it("is shown converted, judged against the marker's band, on the DTO", () => {
    for (const dto of [
      serialiseLabResult(row(), GLUCOSE),
      serialiseLabResultDetail(row(), GLUCOSE, null),
    ]) {
      expect(dto.unit).toBe("mg/dL");
      expect(dto.value).toBeCloseTo(90.09, 2);
      // 5 against 70 to 99 would read as "below".
      expect(dto.rangeStatus).toBe("in-range");
      expect(dto.converted).toBe(true);
      expect(dto.sourceValue).toBe(5);
      expect(dto.sourceUnit).toBe("mmol/L");
    }
  });

  it("moves the printed window with the value", () => {
    const dto = serialiseLabResult(
      row({ value: 6, sourceReferenceLow: 3.9, sourceReferenceHigh: 5.5 }),
      GLUCOSE,
    );
    expect(dto.referenceOrigin).toBe("source");
    expect(dto.referenceLow).toBeCloseTo(70.27, 2);
    expect(dto.referenceHigh).toBeCloseTo(99.1, 2);
    expect(dto.rangeStatus).toBe("above");
  });

  it("is the same number and verdict on the timeline", () => {
    const dto = serialiseLabResult(row(), GLUCOSE);
    const line = shapeLabSeries(
      GLUCOSE,
      [{ ...row(), value: 5, report: null }],
      WINDOW,
    );
    expect(line.excluded).toBe(0);
    expect(line.points[0].value).toBe(dto.value);
    expect(line.points[0].rangeStatus).toBe(dto.rangeStatus);
  });
});

describe("a reading in a unit that does not convert into its marker's", () => {
  const stray = row({ unit: "IU/L" });

  it("keeps its own number and unit and no marker band on the DTO", () => {
    const dto = serialiseLabResult(stray, GLUCOSE);
    expect(dto.unit).toBe("IU/L");
    expect(dto.value).toBe(5);
    expect(dto.catalogReferenceLow).toBeNull();
    expect(dto.catalogReferenceHigh).toBeNull();
    expect(dto.rangeStatus).toBe("unknown");
    expect(dto.converted).toBe(false);
    expect(resolveLabReading(stray, GLUCOSE).onMarkerScale).toBe(false);
  });

  it("is judged only against the window its own report printed", () => {
    const dto = serialiseLabResult(
      row({ unit: "IU/L", sourceReferenceLow: 1, sourceReferenceHigh: 4 }),
      GLUCOSE,
    );
    expect(dto.referenceOrigin).toBe("source");
    expect(dto.rangeStatus).toBe("above");
  });

  it("is left out of the timeline line", () => {
    const line = shapeLabSeries(
      GLUCOSE,
      [{ ...stray, value: 5, report: null }],
      WINDOW,
    );
    expect(line.points).toHaveLength(0);
    expect(line.excluded).toBe(1);
  });
});
