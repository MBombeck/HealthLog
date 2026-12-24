import { describe, expect, it } from "vitest";

import { readRecordedZones } from "../recorded-zones";
import { shownZones } from "../shown-zones";
import { zoneColour } from "../zone-colour";
import type { WorkoutZones } from "../zones";

const computed: WorkoutZones = { model: "tanaka", hrMax: 180, zones: [] };

describe("shownZones", () => {
  it("shows Apple's zones before the server's, open ends as null", () => {
    expect(
      shownZones(
        { source: "app", zones: [{ zone: 1, highBpm: 120.5, seconds: 9 }] },
        computed,
      ),
    ).toEqual({
      model: "apple_health",
      setBy: "app",
      hrMax: null,
      zones: [{ zone: 1, lowBpm: null, highBpm: 120.5, seconds: 9 }],
    });
  });

  it("falls back to the server's zones", () => {
    expect(shownZones(null, computed)).toBe(computed);
    expect(shownZones(undefined, null)).toBeNull();
  });
});

describe("readRecordedZones", () => {
  const zones = [1, 2, 3].map((zone) => ({ zone, seconds: zone }));

  it("reads what the ingest stored, and nothing else", () => {
    expect(readRecordedZones({ source: "system", zones })).toEqual({
      source: "system",
      zones,
    });
    for (const value of [null, undefined, {}, { source: "x", zones }, zones]) {
      expect(readRecordedZones(value)).toBeNull();
    }
  });
});

describe("zoneColour", () => {
  it("gives nine zones nine colours", () => {
    const all = Array.from({ length: 9 }, (_, i) => zoneColour(i + 1));
    expect(new Set(all).size).toBe(9);
    expect(all[0]).toBe("var(--chart-1)");
  });
});
