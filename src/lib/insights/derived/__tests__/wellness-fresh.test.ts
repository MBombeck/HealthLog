import { describe, expect, it } from "vitest";

import { newestScoredDay, wellnessFresh } from "../wellness-scores";

const TODAY = "2026-06-10";

describe("wellnessFresh", () => {
  it("lets yesterday's stress and strain stand, and the day before till noon", () => {
    expect(
      wellnessFresh("STRESS_SCORE", "2026-06-09", TODAY, 20, "2026-06-09"),
    ).toBe(true);
    expect(
      wellnessFresh("STRAIN_SCORE", "2026-06-08", TODAY, 9, "2026-06-09"),
    ).toBe(true);
    expect(
      wellnessFresh("STRAIN_SCORE", "2026-06-08", TODAY, 13, "2026-06-09"),
    ).toBe(false);
    // A band scores the day while it runs.
    expect(wellnessFresh("STRAIN_SCORE", TODAY, TODAY, 13, "2026-06-09")).toBe(
      true,
    );
  });

  it("keeps the last scored day until the run, wherever it is noon first", () => {
    // 14:00 on 10 June in Auckland: the run that scores the 9th comes at 14:45.
    const before = newestScoredDay(new Date("2026-06-10T02:00:00Z"));
    expect(before).toBe("2026-06-08");
    expect(wellnessFresh("STRAIN_SCORE", before, TODAY, 14, before)).toBe(true);
    const after = newestScoredDay(new Date("2026-06-10T06:00:00Z"));
    expect(after).toBe("2026-06-09");
    expect(wellnessFresh("STRAIN_SCORE", before, TODAY, 18, after)).toBe(false);
  });

  it("lets only today's recovery stand", () => {
    expect(wellnessFresh("RECOVERY_SCORE", TODAY, TODAY, 8, "2026-06-09")).toBe(
      true,
    );
    expect(
      wellnessFresh("RECOVERY_SCORE", "2026-06-09", TODAY, 8, "2026-06-09"),
    ).toBe(false);
  });
});
