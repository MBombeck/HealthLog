import { describe, expect, it } from "vitest";

import { readingKind, resolveByOwnNames } from "../marker-name-match";

import type { IndexedMarker } from "../marker-name-match";

const crp: IndexedMarker = {
  id: "crp",
  name: "CRP",
  unit: "mg/L",
  lowerBound: null,
  upperBound: 5,
  panel: null,
  analyteKey: null,
  hidden: false,
  createdAt: new Date("2026-01-01T00:00:00Z"),
  unitChangedAt: null,
  units: [],
};

describe("what a text result says about its marker", () => {
  it.each(["<0.5", "< 0,5", ">90", "≤ 3", "≥1", "<= 3", ">=1", " <0.5 "])(
    "%s is the marker's own measurement, unit printed or not",
    (valueText) => {
      expect(readingKind(valueText)).toBe("numeric");
      const match = resolveByOwnNames({ markers: [crp], aliases: [] }, "CRP", {
        resultKind: readingKind(valueText),
        unit: null,
      });
      expect(match?.marker.id).toBe("crp");
    },
  );

  it.each(["Negative", "Positive", "Trace", "< LOD", "1:80", "1+", ""])(
    "%s may belong to another test of that name",
    (valueText) => {
      expect(readingKind(valueText)).toBe("qualitative");
    },
  );

  it.each([null, undefined])("no text (%s) is a number", (valueText) => {
    expect(readingKind(valueText)).toBe("numeric");
  });
});
