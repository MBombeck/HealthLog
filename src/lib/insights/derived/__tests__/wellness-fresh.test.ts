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
    const before = newestScoredDay(
      new Date("2026-06-10T02:00:00Z"),
      "Pacific/Auckland",
    );
    expect(before).toBe("2026-06-08");
    expect(wellnessFresh("STRAIN_SCORE", before, TODAY, 14, before)).toBe(true);
    const after = newestScoredDay(
      new Date("2026-06-10T06:00:00Z"),
      "Pacific/Auckland",
    );
    expect(after).toBe("2026-06-09");
    expect(wellnessFresh("STRAIN_SCORE", before, TODAY, 18, after)).toBe(false);
  });

  it("counts the days of the person's zone, not UTC days", () => {
    // The run of the 10th starts at 22:45 on the 9th in New York, so the 8th
    // is the last day it finds ended.
    const now = new Date("2026-06-10T14:00:00Z");
    expect(newestScoredDay(now, "Europe/Berlin")).toBe("2026-06-09");
    expect(newestScoredDay(now, "America/New_York")).toBe("2026-06-08");
    // In winter as well: 22:45 again, an hour later in UTC.
    const winter = new Date("2026-01-10T14:00:00Z");
    expect(newestScoredDay(winter, "Europe/Berlin")).toBe("2026-01-09");
    expect(newestScoredDay(winter, "America/New_York")).toBe("2026-01-08");
    // Sao Paulo keeps one time all year; midnight lies between the two.
    expect(newestScoredDay(now, "America/Sao_Paulo")).toBe("2026-06-08");
    expect(newestScoredDay(winter, "America/Sao_Paulo")).toBe("2026-01-09");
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
