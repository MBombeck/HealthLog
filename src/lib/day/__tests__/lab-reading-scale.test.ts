/**
 * The day view shows a lab reading with the figure the labs list shows: an
 * older reading stored in another unit than its marker's is converted into
 * the marker's unit, one that does not convert keeps its own. All data
 * invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rows, units, markerQuery } = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  units: [] as Array<{ biomarkerId: string; unit: string; factor: number }>,
  markerQuery: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    labResult: { findMany: async () => rows },
    biomarker: { findMany: markerQuery },
    biomarkerUnit: { findMany: async () => units },
  },
}));

import { RECORD_SECTION_READERS, type DayFrame } from "@/lib/day/records";

const MARKER = {
  id: "bm_glu",
  name: "Fasting glucose",
  unit: "mg/dL",
  lowerBound: 70,
  upperBound: 99,
  panel: "Metabolic",
  analyteKey: "fasting-glucose",
};

const FRAME: DayFrame = {
  userId: "u1",
  day: "2026-03-02",
  tz: "UTC",
  dayStart: new Date("2026-03-02T00:00:00.000Z"),
  dayEnd: new Date("2026-03-03T00:00:00.000Z"),
  documentsReadable: false,
  hiddenTypes: [],
};

function reading(id: string, value: number, unit: string) {
  return {
    id,
    analyte: "Glucose",
    panel: null,
    value,
    valueText: null,
    unit,
    referenceLow: null,
    referenceHigh: null,
    sourceReferenceLow: null,
    sourceReferenceHigh: null,
    sourceReferenceText: null,
    sourceValue: null,
    sourceUnit: null,
    takenAt: new Date("2026-03-02T08:00:00.000Z"),
    biomarkerId: MARKER.id,
    noteEncrypted: null,
  };
}

beforeEach(() => {
  rows.length = 0;
  units.length = 0;
  markerQuery.mockReset();
  markerQuery.mockResolvedValue([MARKER]);
});

describe("the day view's lab reading", () => {
  it("is on the marker's scale when the stored unit converts", async () => {
    rows.push(reading("lr_1", 5, "mmol/L"));
    const part = await RECORD_SECTION_READERS.labs!(FRAME);
    // The stored 5 beside mmol/L would differ from the list's 90.1 mg/dL.
    expect(part.events[0].meta).toBe("90.1\u00a0mg/dL");
  });

  it("keeps its own number and unit when the stored unit does not convert", async () => {
    rows.push(reading("lr_2", 5, "IU/L"));
    const part = await RECORD_SECTION_READERS.labs!(FRAME);
    expect(part.events[0].meta).toBe("5\u00a0IU/L");
  });

  it("converts by the factor the person gave the unit", async () => {
    rows.push(reading("lr_4", 5, "IU/L"));
    units.push({ biomarkerId: MARKER.id, unit: "IU/L", factor: 2 });
    const part = await RECORD_SECTION_READERS.labs!(FRAME);
    expect(part.events[0].meta).toBe("10\u00a0mg/dL");
  });

  it("reads no marker when no reading of the day names one", async () => {
    rows.push({ ...reading("lr_3", 5, "mmol/L"), biomarkerId: null });
    const part = await RECORD_SECTION_READERS.labs!(FRAME);
    expect(markerQuery).not.toHaveBeenCalled();
    expect(part.events[0].meta).toBe("5\u00a0mmol/L");
  });
});
