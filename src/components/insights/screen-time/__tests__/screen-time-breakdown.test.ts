import { describe, expect, it } from "vitest";

import { summariseWeek } from "../screen-time-breakdown";
import type { ScreenTimeDayDto } from "@/lib/validations/screen-time";

function day(over: Partial<ScreenTimeDayDto>): ScreenTimeDayDto {
  return {
    day: "2026-12-01",
    partial: false,
    totalMinutes: 120,
    eveningMinutes: 30,
    unlocks: 40,
    categories: {},
    apps: null,
    ...over,
  };
}

describe("summariseWeek", () => {
  it("averages complete days only and sums categories and apps over all", () => {
    const week = summariseWeek([
      day({
        eveningMinutes: 20,
        unlocks: 30,
        categories: { social: 50, video: 10 },
        apps: [{ package: "a", label: "A", category: "social", minutes: 50 }],
      }),
      day({
        day: "2026-12-02",
        eveningMinutes: 40,
        unlocks: 50,
        categories: { social: 10 },
        apps: [{ package: "a", label: null, category: "social", minutes: 5 }],
      }),
      day({
        day: "2026-12-03",
        partial: true,
        eveningMinutes: 0,
        unlocks: 2,
        categories: { video: 100 },
      }),
    ]);
    expect(week.eveningAvg).toBe(30);
    expect(week.unlocksAvg).toBe(40);
    expect(week.categories).toEqual([
      ["video", 110],
      ["social", 60],
    ]);
    expect(week.apps).toEqual([{ key: "a", name: "A", minutes: 55 }]);
  });

  it("has no averages without a complete day", () => {
    const week = summariseWeek([day({ partial: true })]);
    expect(week.eveningAvg).toBeNull();
    expect(week.unlocksAvg).toBeNull();
  });
});
