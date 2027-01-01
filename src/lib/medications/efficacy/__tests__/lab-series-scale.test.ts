/**
 * A lab target's series sits on one scale. A reading that does not convert to
 * its marker's unit comes back from the history in its own unit; it must not
 * land in the series, the before/after, or the unit label.
 */
import { describe, expect, it } from "vitest";

import { labReadingsOnOneScale } from "@/lib/medications/efficacy/lab-series";
import type { LabHistoryReading } from "@/lib/mcp/rich-reads";

const reading = (
  id: string,
  takenAt: string,
  value: number | null,
  unit: string,
): LabHistoryReading => ({
  id,
  takenAt,
  value,
  valueText: null,
  unit,
  unitMissing: false,
  referenceLow: null,
  referenceHigh: null,
  rangeStatus: "unknown",
});

describe("labReadingsOnOneScale", () => {
  it("drops a stray reading in a unit that does not convert, oldest first", () => {
    const out = labReadingsOnOneScale([
      reading("c", "2026-03-03T08:00:00Z", 92, "mg/dL"),
      reading("b", "2026-02-01T08:00:00Z", 98, "mg/dl"),
      reading("a", "2026-01-01T08:00:00Z", 5, "IU/L"),
    ]);
    expect(out.map((r) => r.id)).toEqual(["b", "c"]);
    expect(out.at(-1)?.unit).toBe("mg/dL");
  });

  it("follows the newest reading's unit and skips non-numeric rows", () => {
    const out = labReadingsOnOneScale([
      reading("a", "2026-01-01T08:00:00Z", 90, "mg/dL"),
      reading("c", "2026-03-03T08:00:00Z", 5.1, "mmol/L"),
      reading("b", "2026-02-01T08:00:00Z", null, "mmol/L"),
    ]);
    expect(out.map((r) => r.id)).toEqual(["c"]);
  });

  it("returns nothing for a history without numbers", () => {
    expect(
      labReadingsOnOneScale([reading("a", "2026-01-01T08:00:00Z", null, "")]),
    ).toEqual([]);
  });
});
