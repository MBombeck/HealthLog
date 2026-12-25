/**
 * The year-ago baseline of the summaries slice (`avg30LastYear`) reads the
 * DAY buckets of every type in one statement.
 *
 * It used to read them one type at a time, four at once, so a fifteen-type
 * account sent fifteen statements in four waves on every cold slice. The
 * guard here: one read whatever the number of types, each type composed from
 * its own canonical-source buckets as the per-type read composed it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { measurementRollup: { findMany: vi.fn() } },
}));
vi.mock("@/lib/measurements/cumulative-day-totals", async (original) => ({
  ...(await original<
    typeof import("@/lib/measurements/cumulative-day-totals")
  >()),
  readYearAgoDayMeans: vi.fn(async () => new Map([["ACTIVITY_STEPS", 7_400]])),
}));

import { prisma } from "@/lib/db";
import { readYearAgoDayMeans } from "@/lib/measurements/cumulative-day-totals";

import { computeAvg30LastYearMap } from "../summaries-slice-passes";

const FIND = prisma.measurementRollup.findMany as unknown as ReturnType<
  typeof vi.fn
>;
const NOW = Date.UTC(2026, 9, 23, 12);
const DAY = 86_400_000;
const zone = async () => "UTC";

function bucket(
  type: string,
  source: string,
  daysAgo: number,
  count: number,
  mean: number,
) {
  const bucketStart = new Date(NOW - daysAgo * DAY);
  bucketStart.setUTCHours(0, 0, 0, 0);
  return {
    type,
    source,
    bucketStart,
    count,
    mean,
    minValue: mean - 1,
    maxValue: mean + 1,
  };
}

beforeEach(() => {
  FIND.mockReset();
  vi.mocked(readYearAgoDayMeans).mockClear();
});

describe("computeAvg30LastYearMap", () => {
  it("reads every type in one statement", async () => {
    FIND.mockResolvedValue([]);
    const types = Array.from({ length: 15 }, (_, i) => `TYPE_${i}`);
    const out = await computeAvg30LastYearMap("user-1", types, NOW, zone, null);
    expect(FIND).toHaveBeenCalledTimes(1);
    const where = FIND.mock.calls[0][0].where;
    expect(where.type.in).toEqual(types);
    expect(where.granularity).toBe("DAY");
    expect(where.bucketStart.gte.getTime()).toBeLessThan(
      where.bucketStart.lt.getTime(),
    );
    expect([...out.keys()]).toEqual(types);
    expect([...out.values()].every((v) => v === null)).toBe(true);
  });

  it("keeps one source per day and composes each type on its own", async () => {
    FIND.mockResolvedValue([
      // Weight on one day from two sources: the ladder keeps Withings.
      bucket("WEIGHT", "MANUAL", 380, 1, 90),
      bucket("WEIGHT", "WITHINGS", 380, 1, 80),
      bucket("WEIGHT", "WITHINGS", 379, 3, 82),
      bucket("BLOOD_PRESSURE_SYS", "WITHINGS", 381, 2, 130),
    ]);
    const out = await computeAvg30LastYearMap(
      "user-1",
      ["BLOOD_PRESSURE_SYS", "WEIGHT", "BODY_FAT"],
      NOW,
      zone,
      null,
    );
    expect(out.get("WEIGHT")).toBeCloseTo((80 + 3 * 82) / 4, 10);
    expect(out.get("BLOOD_PRESSURE_SYS")).toBe(130);
    expect(out.get("BODY_FAT")).toBeNull();
  });

  it("reads nothing for no types", async () => {
    const none = await computeAvg30LastYearMap("user-1", [], NOW, zone, null);
    expect(none.size).toBe(0);
    expect(FIND).not.toHaveBeenCalled();
    expect(readYearAgoDayMeans).not.toHaveBeenCalled();
  });

  it("reads the summed types from their local day totals, not the tier", async () => {
    FIND.mockResolvedValue([bucket("WEIGHT", "WITHINGS", 380, 1, 80)]);
    const out = await computeAvg30LastYearMap(
      "user-1",
      ["ACTIVITY_STEPS", "WEIGHT", "FLIGHTS_CLIMBED"],
      NOW,
      zone,
      null,
    );
    expect(FIND.mock.calls[0][0].where.type.in).toEqual(["WEIGHT"]);
    expect(readYearAgoDayMeans).toHaveBeenCalledTimes(1);
    expect(out).toEqual(
      new Map([
        ["ACTIVITY_STEPS", 7_400],
        ["WEIGHT", 80],
        ["FLIGHTS_CLIMBED", null],
      ]),
    );
  });
});
