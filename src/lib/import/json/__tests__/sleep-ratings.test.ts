/**
 * The night ratings of a JSON import read the account's source priority once
 * for the whole file and hand it to every write, rather than once per night.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: vi.fn(async () => "Europe/Berlin"),
}));
vi.mock("@/lib/rollups/measurement-read", () => ({
  loadUserSourcePriority: vi.fn(async () => ({ order: ["MANUAL"] })),
}));
vi.mock("@/lib/sleep/rating", () => ({
  readSleepRatings: vi.fn(async () => new Map()),
  writeSleepRating: vi.fn(async () => ({
    created: true,
    measuredAt: new Date("2026-03-10T05:30:00.000Z"),
  })),
}));

import { importJsonSleepRatings } from "@/lib/import/json/sleep-ratings";
import { newJsonImportTally } from "@/lib/import/json/tally";
import { loadUserSourcePriority } from "@/lib/rollups/measurement-read";
import { writeSleepRating } from "@/lib/sleep/rating";

describe("importJsonSleepRatings", () => {
  it("loads the source priority once and passes it to every write", async () => {
    const tally = newJsonImportTally();
    const rows = ["2026-03-08", "2026-03-09", "2026-03-10"].map((day) => ({
      type: "SLEEP_QUALITY_SELF",
      value: 3,
      unit: "score",
      measuredAt: `${day}T05:30:00.000Z`,
    }));

    await importJsonSleepRatings("u-1", rows, tally);

    expect(loadUserSourcePriority).toHaveBeenCalledTimes(1);
    expect(writeSleepRating).toHaveBeenCalledTimes(3);
    for (const [args] of vi.mocked(writeSleepRating).mock.calls) {
      expect(args).toMatchObject({ priorityJson: { order: ["MANUAL"] } });
    }
  });
});
