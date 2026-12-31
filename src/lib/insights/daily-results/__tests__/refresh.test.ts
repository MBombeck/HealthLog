/** Which stored days come up again, and which write asks for it. */
import { describe, expect, it } from "vitest";

import { wellnessFresh } from "@/lib/insights/derived/wellness-scores";
import { STALE_STAMP } from "@/lib/insights/strain-stale";

import { touchesDailyResults } from "../inputs";
import { dueDays, localDaysOfBucket } from "../refresh";

const MIN = 60_000;
const NOW = Date.parse("2026-06-10T07:00:00.000Z");

const due = (
  inputs: Record<string, number>,
  stamps: Record<string, number> = {},
) =>
  dueDays({
    inputs: new Map(Object.entries(inputs)),
    stamps: new Map(Object.entries(stamps)),
    since: NOW,
    from: "2026-05-01",
    newest: "2026-06-09",
  });

describe("dueDays", () => {
  it("takes a day whose input is newer than its result, and no other", () => {
    expect(
      due(
        { "2026-06-07": NOW, "2026-06-08": NOW - 120 * MIN },
        { "2026-06-07": NOW - 60 * MIN, "2026-06-08": NOW - 60 * MIN },
      ),
    ).toEqual(["2026-06-07"]);
  });

  it("does not trust a result read within a minute of the write", () => {
    expect(due({ "2026-06-07": NOW }, { "2026-06-07": NOW + MIN / 2 })).toEqual(
      ["2026-06-07"],
    );
    expect(due({ "2026-06-07": NOW }, { "2026-06-07": NOW + 2 * MIN })).toEqual(
      [],
    );
  });

  it("tries a day without a result when its data is new, or it is the newest", () => {
    const old = NOW - 600 * MIN;
    expect(
      due({ "2026-06-06": old, "2026-06-07": NOW, "2026-06-09": old }),
    ).toEqual(["2026-06-07", "2026-06-09"]);
  });

  it("stays inside the window and leaves the unfinished day", () => {
    expect(due({ "2026-04-30": NOW, "2026-06-10": NOW })).toEqual([]);
  });

  it("takes a day marked by a deleted workout without any input left", () => {
    expect(due({}, { "2026-06-05": STALE_STAMP.getTime() })).toEqual([
      "2026-06-05",
    ]);
  });
});

describe("localDaysOfBucket", () => {
  const bucket = new Date("2026-06-09T00:00:00.000Z");
  it("names every local day a UTC day overlaps", () => {
    expect(localDaysOfBucket(bucket, "UTC")).toEqual(["2026-06-09"]);
    expect(localDaysOfBucket(bucket, "Europe/Berlin")).toEqual([
      "2026-06-09",
      "2026-06-10",
    ]);
    expect(localDaysOfBucket(bucket, "America/New_York")).toEqual([
      "2026-06-08",
      "2026-06-09",
    ]);
  });
});

describe("touchesDailyResults", () => {
  it("answers for inputs, never for a result itself", () => {
    expect(touchesDailyResults(["WEIGHT", "SLEEP_DURATION"])).toBe(true);
    expect(touchesDailyResults(["WEIGHT"])).toBe(false);
    // A stored score writes a row too; it must not ask for itself again.
    expect(
      touchesDailyResults(["STRAIN_SCORE", "STRESS_SCORE", "RECOVERY_SCORE"]),
    ).toBe(false);
  });
});

describe("wellnessFresh", () => {
  const today = "2026-06-10";
  it("lets yesterday's stress and strain stand, and the day before till noon", () => {
    expect(wellnessFresh("STRESS_SCORE", "2026-06-09", today, 20)).toBe(true);
    expect(wellnessFresh("STRAIN_SCORE", "2026-06-08", today, 9)).toBe(true);
    expect(wellnessFresh("STRAIN_SCORE", "2026-06-08", today, 13)).toBe(false);
    // A band scores the day while it runs.
    expect(wellnessFresh("STRAIN_SCORE", today, today, 13)).toBe(true);
  });
  it("lets only today's recovery stand", () => {
    expect(wellnessFresh("RECOVERY_SCORE", today, today, 8)).toBe(true);
    expect(wellnessFresh("RECOVERY_SCORE", "2026-06-09", today, 8)).toBe(false);
  });
});
