/**
 * The dashboard summary's pulse card reads the web tile's headline in the
 * summary's one latest-reading statement: of the latest day, the reading of
 * the source the person's ladder puts first, not the newest of any source.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";
import { readLatestEver } from "@/lib/dashboard/summary-reads";
import { readLatestCanonical } from "@/lib/measurements/latest-canonical";

const prisma = getPrismaClient();
const USER = "summary-pulse-headline";
const PRIORITY = {
  metricPriority: { restingHeartRate: ["WHOOP", "APPLE_HEALTH"] },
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
        type: "RESTING_HEART_RATE",
        value: 52,
        unit: "bpm",
        source: "WHOOP",
        measuredAt: at(1),
      },
      // Newer, but from the source the ladder ranks second.
      {
        userId: USER,
        type: "RESTING_HEART_RATE",
        value: 58,
        unit: "bpm",
        source: "APPLE_HEALTH",
        measuredAt: at(2),
      },
      {
        userId: USER,
        type: "WEIGHT",
        value: 80,
        unit: "kg",
        source: "MANUAL",
        measuredAt: at(2),
      },
    ],
  });
});

describe("the summary's latest read with the canonical arm", () => {
  it("reads the pulse card's type as the web tile does, every other type as before", async () => {
    const types = ["RESTING_HEART_RATE", "PULSE", "WEIGHT"] as const;
    const rows = await readLatestEver(prisma, USER, types, null, {
      types: ["RESTING_HEART_RATE", "PULSE"],
      priorityJson: PRIORITY,
    });
    const by = new Map(rows.map((r) => [r.type, Number(r.value)]));
    const [tile] = await readLatestCanonical(USER, PRIORITY, null, [
      "RESTING_HEART_RATE",
    ]);
    expect(by.get("RESTING_HEART_RATE")).toBe(Number(tile.value));
    expect(by.get("RESTING_HEART_RATE")).toBe(52);
    expect(by.get("WEIGHT")).toBe(80);
    expect(by.has("PULSE")).toBe(false);
    const plain = await readLatestEver(prisma, USER, types);
    expect(
      Number(plain.find((r) => r.type === "RESTING_HEART_RATE")?.value),
    ).toBe(58);
  });

  it("keeps the time bound with the canonical arm", async () => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const rows = await readLatestEver(
      prisma,
      USER,
      ["RESTING_HEART_RATE", "WEIGHT"],
      tomorrow,
      { types: ["RESTING_HEART_RATE"], priorityJson: PRIORITY },
    );
    expect(rows).toEqual([]);
  });
});
