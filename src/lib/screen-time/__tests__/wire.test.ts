import { describe, expect, it } from "vitest";

import { hcAggregateSchema } from "@/lib/validations/health-connect-sync";

const base = {
  metric: "SCREEN_TIME_DAY",
  day: "2026-12-05",
  partial: false,
  computedAt: "2026-12-06T08:00:00Z",
  totalMinutes: 213,
  eveningMinutes: 48,
  unlocks: 61,
  categories: { social: 80, video: 40, other: 43 },
  appLevel: false,
};

describe("the SCREEN_TIME_DAY aggregate", () => {
  it("parses a day without app names", () => {
    expect(hcAggregateSchema.safeParse(base).success).toBe(true);
  });

  it("takes apps with the switch on and does not refuse them with it off", () => {
    const apps = [
      {
        package: "org.example",
        label: "Example",
        category: "social",
        minutes: 34,
      },
    ];
    expect(
      hcAggregateSchema.safeParse({ ...base, appLevel: true, apps }).success,
    ).toBe(true);
    // With the switch off the list is accepted and then ignored by the
    // writer, so the day that switches app names off is never refused.
    expect(hcAggregateSchema.safeParse({ ...base, apps }).success).toBe(true);
  });

  it("refuses an unknown category, an evening longer than three hours and an unknown key", () => {
    expect(
      hcAggregateSchema.safeParse({ ...base, categories: { dating: 3 } })
        .success,
    ).toBe(false);
    expect(
      hcAggregateSchema.safeParse({ ...base, eveningMinutes: 181 }).success,
    ).toBe(false);
    expect(hcAggregateSchema.safeParse({ ...base, pickups: 3 }).success).toBe(
      false,
    );
  });
});
