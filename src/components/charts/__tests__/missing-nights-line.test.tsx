import { describe, expect, it } from "vitest";

import { seriesLayers } from "../health-chart/chart-layers";

/** The main line of a one-series chart, as the plot is handed it. */
function lineOf(type: string): { connectNulls: boolean } {
  const layers = seriesLayers({
    types: [type],
    colors: ["var(--chart-1)"],
    label: (name) => name,
    t: (key) => key,
    mini: true,
    showBands: false,
    showMA: false,
    showTrend: false,
    compareBaseline: "none",
    hasComparisonData: false,
    animationsEnabled: false,
  }).flat() as Array<{ props: { connectNulls: boolean } } | false>;
  const [line] = layers.filter((layer) => layer !== false);
  return line.props;
}

describe("the line of a series", () => {
  it("breaks where a sleep apnea night is missing", () => {
    expect(lineOf("PAP_USAGE").connectNulls).toBe(false);
  });

  it("runs over a missing day of any other reading", () => {
    expect(lineOf("WEIGHT").connectNulls).toBe(true);
  });
});
