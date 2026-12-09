/**
 * Every readiness input added in 1.51 names its study in the method sheet,
 * the readiness method carries the day it changed, and the strain ring is
 * progress without a band.
 */
import { describe, expect, it } from "vitest";

import { strainRing } from "@/lib/dashboard/score-rings";
import {
  READINESS_DAMPER_KEYS,
  READINESS_METHOD_REVISED,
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

  it("names a reference for each new input and the day it changed", () => {
    const referenced = method.references.map((r) => r.key);
    for (const key of ["load", "sleepDebt", "temperature", "spo2"]) {
      expect(referenced).toContain(key);
    }
    for (const r of method.references) {
      expect(r.url).toMatch(/^https:\/\/doi\.org\//);
    }
    expect(method.revised).toBe(READINESS_METHOD_REVISED);
    expect(scoreMethod("SLEEP_SCORE").revised).toBeNull();
  });

  it("names the effort study on strain", () => {
    const strain = scoreMethod("STRAIN_SCORE");
    expect(strain.inputs.map((i) => i.key)).toContain("effort");
    expect(strain.references.map((r) => r.key)).toEqual(["effort"]);
  });
});

describe("strain ring", () => {
  const now = new Date("2026-12-09T09:00:00Z");

  it("is progress: never a band, current within 48 hours", () => {
    expect(strainRing(64, "2026-12-08T12:00:00.000Z", now)).toEqual({
      id: "STRAIN_SCORE",
      score: 64,
      band: null,
      fresh: true,
      asOfDay: "2026-12-08",
    });
    expect(strainRing(64, "2026-12-06T12:00:00.000Z", now).fresh).toBe(false);
    expect(strainRing(64, undefined, now)).toEqual({
      id: "STRAIN_SCORE",
      score: 64,
      band: null,
      fresh: false,
    });
  });
});
