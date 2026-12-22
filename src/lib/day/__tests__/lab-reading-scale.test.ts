/**
 * The day view shows a lab reading with the figure the labs list shows: an
 * older reading stored in another unit than its marker's is converted into
 * the marker's unit, one that does not convert keeps its own. All data
 * invented.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { rows } = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
}));

vi.mock("@/lib/db", () => ({
  prisma: { labResult: { findMany: async () => rows } },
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
    biomarker: MARKER,
    noteEncrypted: null,
  };
}

beforeEach(() => {
  rows.length = 0;
});

describe("the day view's lab reading", () => {
  it("is on the marker's scale when the stored unit converts", async () => {
    rows.push(reading("lr_1", 5, "mmol/L"));
    const part = await RECORD_SECTION_READERS.labs!(FRAME);
    // The stored 5 beside mmol/L would differ from the list's 90.1 mg/dL.
    expect(part.events[0].meta).toBe("90.1 mg/dL");
  });

  it("keeps its own number and unit when the stored unit does not convert", async () => {
    rows.push(reading("lr_2", 5, "IU/L"));
    const part = await RECORD_SECTION_READERS.labs!(FRAME);
    expect(part.events[0].meta).toBe("5 IU/L");
  });
});
