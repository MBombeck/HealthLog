import { describe, expect, it } from "vitest";

import type { Formatters } from "@/lib/format-locale";
import type { ScoreDetailComponent } from "@/lib/insights/score-detail/types";

import { scorePartMeta, type Translate } from "../score-reading";

const t: Translate = (key, params) =>
  params ? `${key}(${JSON.stringify(params)})` : key;
const fmt = {
  integer: (n: number) => String(n),
  number: (n: number) => String(n),
} as unknown as Formatters;

function activity(unit: string, value: number): ScoreDetailComponent {
  return {
    key: "ACTIVITY",
    value: 80,
    weight: 0.2,
    observed: { value, unit, asOf: "2026-07-31", label: null },
    usual: null,
    valuesRoute: null,
  } as unknown as ScoreDetailComponent;
}

describe("the activity pillar's reading", () => {
  it("reads steps per day when the steps part decides", () => {
    expect(
      scorePartMeta("HEALTH_SCORE", activity("steps/day", 8_000), t, fmt),
    ).toContain("insights.healthScore.observedActivity");
  });

  it("reads weekly minutes, never steps, when the exercise part decides", () => {
    const meta = scorePartMeta(
      "HEALTH_SCORE",
      activity("min/week", 193),
      t,
      fmt,
    )!;
    expect(meta).not.toContain("observedActivity");
    expect(meta.endsWith("charts.perWeek")).toBe(true);
  });
});
