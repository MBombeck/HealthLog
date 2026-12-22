import { describe, expect, it } from "vitest";

import { nutrientTileBlocks } from "@/lib/dashboard/nutrient-tiles";

const TODAY = new Date().toISOString().slice(0, 10);
const dayBefore = (n: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000)
    .toISOString()
    .slice(0, 10);

describe("the dashboard nutrient tiles", () => {
  it("leave out a Health Connect zero on a day without energy", () => {
    const blocks = nutrientTileBlocks(
      [
        {
          nutrient: "water",
          day: dayBefore(2),
          amount: 2000,
          source: "MANUAL",
        },
        {
          nutrient: "water",
          day: dayBefore(1),
          amount: 0,
          source: "HEALTH_CONNECT",
        },
        {
          nutrient: "energy",
          day: dayBefore(1),
          amount: 0,
          source: "HEALTH_CONNECT",
        },
      ],
      TODAY,
    );
    expect(blocks.water?.summary.count).toBe(1);
    expect(blocks.water?.summary.latest).toBe(2000);
    expect(blocks.water?.summary.avg7).toBe(2000);
    expect(blocks.energy).toBeNull();
  });

  it("show today as the latest value and keep it out of the mean", () => {
    const blocks = nutrientTileBlocks(
      [
        {
          nutrient: "energy",
          day: dayBefore(1),
          amount: 2400,
          source: "APPLE_HEALTH",
        },
        { nutrient: "energy", day: TODAY, amount: 600, source: "APPLE_HEALTH" },
      ],
      TODAY,
    );
    expect(blocks.energy?.summary.latest).toBe(600);
    expect(blocks.energy?.summary.count).toBe(2);
    expect(blocks.energy?.summary.avg7).toBe(2400);
    expect(blocks.energy?.lastSeenAt).toBe(`${TODAY}T00:00:00.000Z`);
  });

  it("show today alone as the latest value with no mean yet", () => {
    const blocks = nutrientTileBlocks(
      [{ nutrient: "water", day: TODAY, amount: 500, source: "MANUAL" }],
      TODAY,
    );
    expect(blocks.water?.summary.latest).toBe(500);
    expect(blocks.water?.summary.count).toBe(1);
    expect(blocks.water?.summary.mean).toBeNull();
    expect(blocks.water?.summary.avg7).toBeNull();
    expect(blocks.water?.summary.slope7).toBeNull();
    expect(blocks.water?.lastSeenAt).toBe(`${TODAY}T00:00:00.000Z`);
  });
});
