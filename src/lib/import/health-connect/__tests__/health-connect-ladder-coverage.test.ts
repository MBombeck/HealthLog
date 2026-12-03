import { describe, expect, it } from "vitest";

import type { MeasurementType } from "@/generated/prisma/client";
import { metricKeyForType } from "@/lib/measurements/cumulative-day-sum";
import { DEFAULT_SOURCE_PRIORITY } from "@/lib/validations/source-priority";

import { DAILY_SUM_SPECS, INSTANT_SPECS } from "../mapper";

/**
 * Every measurement type Health Connect writes, read off the mapper: the
 * spot readings (each spec mapped over a row whose every column holds a
 * value), the day totals, and the two dense types the importer writes itself.
 */
function healthConnectTypes(): Set<MeasurementType> {
  const types = new Set<MeasurementType>(["PULSE", "SLEEP_DURATION"]);
  for (const spec of INSTANT_SPECS) {
    const row = Object.fromEntries(spec.columns.map((c) => [c, 1]));
    for (const mapped of spec.map(row)) types.add(mapped.type);
  }
  for (const spec of DAILY_SUM_SPECS) types.add(spec.type);
  return types;
}

describe("Health Connect on the source ladders", () => {
  it("is ranked on the ladder of every type it writes", () => {
    // A source a ladder does not name ranks below every source it does and
    // is missing from the settings editor. Pulse and sleep from Health
    // Connect lost every shared day that way, and the editor listed only
    // "Manual entry" for pulse.
    const types = healthConnectTypes();
    expect(types.size).toBeGreaterThanOrEqual(15);

    const checked: string[] = [];
    const unranked: string[] = [];
    for (const type of types) {
      const key = metricKeyForType(type);
      if (key === null) continue;
      checked.push(key);
      if (!DEFAULT_SOURCE_PRIORITY[key].includes("HEALTH_CONNECT")) {
        unranked.push(`${type} (${key})`);
      }
    }
    // The match set must not be empty, or the check proves nothing.
    expect(checked).toContain("pulse");
    expect(checked).toContain("sleep");
    expect(checked.length).toBeGreaterThanOrEqual(10);
    expect(unranked).toEqual([]);
  });
});
