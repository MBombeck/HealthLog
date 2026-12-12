/**
 * Every readiness input added in 1.51 names its study in the method sheet.
 */
import { describe, expect, it } from "vitest";

import {
  READINESS_DAMPER_KEYS,
  READINESS_WEIGHTS,
} from "@/lib/insights/derived/readiness";

import { scoreMethod } from "../method";

describe("readiness method", () => {
  const method = scoreMethod("READINESS");

  it("lists every weighted part and both dampers", () => {
    expect(method.inputs.map((i) => i.key).sort()).toEqual(
      [...Object.keys(READINESS_WEIGHTS), ...READINESS_DAMPER_KEYS].sort(),
    );
    for (const key of READINESS_DAMPER_KEYS) {
      expect(method.inputs.find((i) => i.key === key)?.weight).toBeNull();
    }
  });

  it("names a reference for each new input", () => {
    const referenced = method.references.map((r) => r.key);
    for (const key of ["load", "sleepDebt", "temperature", "spo2"]) {
      expect(referenced).toContain(key);
    }
    for (const r of method.references) {
      expect(r.url).toMatch(/^https:\/\/doi\.org\//);
    }
  });

  it("names the effort study on strain", () => {
    const strain = scoreMethod("STRAIN_SCORE");
    expect(strain.inputs.map((i) => i.key)).toContain("effort");
    expect(strain.references.map((r) => r.key)).toEqual(["effort"]);
  });
});
