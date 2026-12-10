import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/analytics/range-delta", () => ({
  computeRangeDelta: vi.fn(),
}));

import { computeRangeDelta } from "@/lib/analytics/range-delta";
import type {
  RangeDeltaResult,
  WindowAggregate,
} from "@/lib/analytics/range-shared";

import { plainCard } from "../cards";
import { withMonthTrends } from "../month-trend";

const known = { timezone: "Europe/Berlin", priorityJson: null };
const now = new Date("2026-07-03T08:00:00.000Z");

function card(kind: "weight" | "bmi", spark: number[]) {
  return plainCard(kind, kind, {
    latestValue: spark[spark.length - 1] ?? null,
    spark,
    updatedAt: null,
    allTimeCount: spark.length,
    lastSeenAt: null,
  });
}

const window = (mean: number): WindowAggregate => ({
  count: 30,
  min: mean,
  max: mean,
  mean,
  sum: mean * 30,
});

function delta(trend: RangeDeltaResult["trend"]): RangeDeltaResult {
  return {
    range: "30d",
    windowDays: 30,
    granularity: "DAY",
    current: window(60.5),
    previous: window(62),
    delta: trend === "unknown" ? null : -1.5,
    deltaPct: trend === "unknown" ? null : -0.024,
    trend,
  };
}

beforeEach(() => {
  vi.mocked(computeRangeDelta).mockReset();
});

describe("withMonthTrends: BMI follows the weight card", () => {
  it("gives BMI the weight card's month comparison", async () => {
    vi.mocked(computeRangeDelta).mockResolvedValue(delta("down"));
    // 1.80 m: 62 kg -> 60.5 kg is 19.1 -> 18.7. Its own sparkline, judged
    // against a one-unit floor, reads flat.
    const cards = [card("weight", [62, 60.5]), card("bmi", [19.1, 18.7])];
    expect(cards[1].trend).toBe("flat");

    const out = await withMonthTrends("user-1", cards, known, now);
    const weight = out.find((c) => c.kind === "weight");
    const bmi = out.find((c) => c.kind === "bmi");

    expect(weight?.trend).toBe("down");
    expect(bmi?.trend).toBe("down");
    expect(bmi?.trendWindowDays).toBe(weight?.trendWindowDays);
    // One comparison for weight; BMI does not read the rows a second time.
    expect(computeRangeDelta).toHaveBeenCalledTimes(1);
  });

  it("gives BMI the weight card's sparkline trend when there is no previous month", async () => {
    vi.mocked(computeRangeDelta).mockResolvedValue(delta("unknown"));
    const cards = [card("weight", [62, 60.5]), card("bmi", [19.1, 18.7])];

    const out = await withMonthTrends("user-1", cards, known, now);
    const bmi = out.find((c) => c.kind === "bmi");

    expect(bmi?.trend).toBe("down");
    expect(bmi?.trendWindowDays).toBeNull();
  });
});
