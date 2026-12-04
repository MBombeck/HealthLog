import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { ChartDotLegend } from "../chart-dot-legend";
import { richTooltipContent } from "../chart-tooltip";

describe("richTooltipContent", () => {
  const content = richTooltipContent({
    label: (minute) => `${String(minute)} min`,
    formatter: (value, name) =>
      name === "band" ? [null, null] : [`${String(value)} bpm`, "Pulse"],
  });

  it("draws the label and one row per series in the shared shape", () => {
    const html = renderToStaticMarkup(
      content({
        active: true,
        label: 12,
        payload: [
          { name: "mean", value: 61, color: "var(--chart-5)" },
          { name: "band", value: [55, 70] },
        ],
      }),
    );
    expect(html).toContain('data-slot="rich-chart-tooltip"');
    expect(html).toContain("12 min");
    expect(html.match(/data-slot="rich-chart-tooltip-row"/g)).toHaveLength(1);
    expect(html).toContain("background-color:var(--chart-5)");
    expect(html).toMatch(/tabular-nums[^>]*>61 bpm</);
  });

  it("draws nothing while the pointer is off the plot", () => {
    expect(
      renderToStaticMarkup(content({ active: false, label: 1, payload: [] })),
    ).toBe("");
  });

  it("a per-cell colour wins over the series colour", () => {
    const html = renderToStaticMarkup(
      richTooltipContent({
        formatter: (value) => [String(value), "Days"],
        color: () => "var(--scale-good)",
      })({
        active: true,
        label: "4",
        payload: [{ value: 9, color: "var(--chart-1)" }],
      }),
    );
    expect(html).toContain("background-color:var(--scale-good)");
    expect(html).not.toContain("var(--chart-1)");
  });
});

describe("ChartDotLegend", () => {
  it("names each entry in the foreground colour beside a dot of its own", () => {
    const html = renderToStaticMarkup(
      <ChartDotLegend
        items={[
          { label: "Deep", color: "var(--sleep-deep)" },
          { label: "REM", color: "var(--sleep-rem)" },
        ]}
      />,
    );
    expect(html.match(/data-slot="chart-legend-series"/g)).toHaveLength(2);
    expect(html).toContain("text-foreground");
    expect(html).toContain("background:var(--sleep-rem)");
    expect(html).not.toMatch(/style="color:/);
  });

  it("draws nothing without entries", () => {
    expect(renderToStaticMarkup(<ChartDotLegend items={[]} />)).toBe("");
  });
});
