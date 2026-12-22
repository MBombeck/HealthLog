/**
 * A metric's point value reads the one headline rule on every surface: of the
 * latest day, the reading of the source the person's ladder puts first. Two
 * scales report the same day here; the newest row is the second-ranked one.
 * The dashboard tile (`readLatestCanonical`), the summary's latest read
 * (`readLatestEver`'s canonical arm), the summary's sparkline point for the
 * day (`readSparkBuckets`) and the rows the Coach and the insight
 * features read (`readNewestRowsPerType` with `ladder`) must all agree.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import {
  readLatestEver,
  readSparkBuckets,
} from "@/lib/dashboard/summary-reads";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";
import { readLatestCanonical } from "@/lib/measurements/latest-canonical";
import { readNewestRowsPerType } from "@/lib/measurements/newest-per-type";

const prisma = getPrismaClient();
const USER = "point-value-source-ladder";
const PRIORITY = {
  metricPriority: { weight: ["WITHINGS", "APPLE_HEALTH"] },
};

beforeAll(async () => {
  await truncateAllTables(prisma);
  await prisma.user.create({
    data: { id: USER, username: USER, sourcePriorityJson: PRIORITY },
  });
  const day = new Date();
  day.setUTCHours(0, 0, 0, 0);
  const at = (h: number) => new Date(day.getTime() + h * 3_600_000);
  await prisma.measurement.createMany({
    data: [
      {
        userId: USER,
        type: "WEIGHT",
        value: 80,
        unit: "kg",
        source: "WITHINGS",
        measuredAt: at(1),
      },
      // Newer, but from the source the ladder ranks second.
      {
        userId: USER,
        type: "WEIGHT",
        value: 83,
        unit: "kg",
        source: "APPLE_HEALTH",
        measuredAt: at(2),
      },
    ],
  });
  await recomputeUserRollups(USER, { granularities: ["DAY"] });
});

describe("a point value reads the headline rule", () => {
  it("names the tile's figure in the summary's latest read", async () => {
    const [tile] = await readLatestCanonical(USER, PRIORITY, null, ["WEIGHT"]);
    expect(Number(tile.value)).toBe(80);
    const [summary] = await readLatestEver(prisma, USER, ["WEIGHT"], null, {
      priorityJson: PRIORITY,
    });
    expect(Number(summary.value)).toBe(Number(tile.value));
    // Without the arm the read is the newest row of any source.
    const [plain] = await readLatestEver(prisma, USER, ["WEIGHT"]);
    expect(Number(plain.value)).toBe(83);
  });

  it("keeps only the ladder's source in the rows the Coach and features read", async () => {
    const { rows } = await readNewestRowsPerType(USER, ["WEIGHT"], {
      perTypeCap: 10,
      ladder: { priorityJson: PRIORITY, timeZone: "UTC" },
    });
    expect(rows.map((r) => [r.source, r.value])).toEqual([["WITHINGS", 80]]);
    const { rows: raw } = await readNewestRowsPerType(USER, ["WEIGHT"], {
      perTypeCap: 10,
    });
    expect(raw).toHaveLength(2);
  });

  it("ends the summary's sparkline on one point per day, the ladder's source", async () => {
    const spark = await readSparkBuckets(prisma, USER, ["WEIGHT"], 7, PRIORITY);
    expect(spark.map((r) => Number(r.mean))).toEqual([80]);
  });
});
