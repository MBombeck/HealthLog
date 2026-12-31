import { describe, expect, it } from "vitest";

import { wellnessFresh } from "../wellness-scores";

const TODAY = "2026-06-10";

describe("wellnessFresh", () => {
  it("lets yesterday's stress and strain stand, and the day before till noon", () => {
    expect(wellnessFresh("STRESS_SCORE", "2026-06-09", TODAY, 20)).toBe(true);
    expect(wellnessFresh("STRAIN_SCORE", "2026-06-08", TODAY, 9)).toBe(true);
    expect(wellnessFresh("STRAIN_SCORE", "2026-06-08", TODAY, 13)).toBe(false);
    // A band scores the day while it runs.
    expect(wellnessFresh("STRAIN_SCORE", TODAY, TODAY, 13)).toBe(true);
  });

  it("lets only today's recovery stand", () => {
    expect(wellnessFresh("RECOVERY_SCORE", TODAY, TODAY, 8)).toBe(true);
    expect(wellnessFresh("RECOVERY_SCORE", "2026-06-09", TODAY, 8)).toBe(false);
  });
});
