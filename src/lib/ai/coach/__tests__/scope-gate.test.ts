/** What a switched-off module takes from the models (`scope-gate.ts`). */
import { describe, expect, it } from "vitest";

import { MODULE_KEYS, type ModuleKey } from "@/lib/modules/registry";
import { admitCoachSources, coachExclusions } from "../scope-gate";

function mapWithout(...off: ModuleKey[]): Record<ModuleKey, boolean> {
  return Object.fromEntries(
    MODULE_KEYS.map((key) => [key, !off.includes(key)]),
  ) as Record<ModuleKey, boolean>;
}

describe("coachExclusions", () => {
  it("adds nothing while every module is on", () => {
    expect([...coachExclusions({ excludeMetrics: [] }, mapWithout())]).toEqual(
      [],
    );
  });

  it("takes medications and their adherence with the Medications module", () => {
    const excluded = coachExclusions(
      { excludeMetrics: [] },
      mapWithout("medications"),
    );
    expect([...excluded]).toEqual(["medications"]);
    expect([...admitCoachSources(["compliance", "weight"], excluded)]).toEqual([
      "weight",
    ]);
  });

  it("joins the person's selection and the switched-off modules", () => {
    const excluded = coachExclusions(
      { excludeMetrics: ["weight"] },
      mapWithout("mood", "sleep"),
    );
    expect([...excluded].sort()).toEqual(["mood", "sleep", "weight"]);
  });
});
