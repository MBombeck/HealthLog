import { describe, expect, it } from "vitest";

import { INSTANT_SPECS } from "@/lib/import/health-connect/mapper";

import { rereadKindsOf } from "../rereads";

describe("rereadKindsOf", () => {
  it("names a kind for every reading type a phone's records become", () => {
    // A type without one would stay missing after its exclusion is removed.
    const types = INSTANT_SPECS.flatMap((spec) =>
      spec
        .map(Object.fromEntries(spec.columns.map((column) => [column, 5])))
        .map((row) => row.type),
    );
    expect(types.length).toBeGreaterThan(10);
    expect(types.filter((type) => rereadKindsOf(type).length === 0)).toEqual(
      [],
    );
  });

  it("asks for day totals by their metric", () => {
    expect(rereadKindsOf("ACTIVITY_STEPS")).toEqual(["STEPS_COUNT_TOTAL"]);
    expect(rereadKindsOf("PHONE_UNLOCKS")).toEqual(["SCREEN_TIME_DAY"]);
    expect(rereadKindsOf("PULSE")).toEqual(["HeartRateRecord"]);
    // Nothing Health Connect sends.
    expect(rereadKindsOf("VISCERAL_FAT")).toEqual([]);
  });
});
