/**
 * Each overlay line over the night timeline gets its own scale on the right
 * (#1419): one axis per drawn line, in the line's colour, with round ticks
 * inside the line's domain. Recharts is replaced by pass-through parts so the
 * props the chart gives its axes can be read without a browser layout.
 */
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const yAxisProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("recharts", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  const Leaf = () => null;
  return {
    ResponsiveContainer: Pass,
    ComposedChart: Pass,
    CartesianGrid: Leaf,
    Line: Leaf,
    ReferenceArea: Leaf,
    Tooltip: Leaf,
    XAxis: Leaf,
    YAxis: (props: Record<string, unknown>) => {
      yAxisProps.push(props);
      return null;
    },
  };
});

import type { HypnogramLayout } from "@/lib/sleep/hypnogram-layout";

import {
  SleepHypnogramChart,
  type HypnogramOverlayLine,
} from "../sleep-hypnogram-chart";

const FROM = Date.parse("2026-11-29T22:00:00Z");
const TO = Date.parse("2026-11-30T06:00:00Z");
const BUCKET = 5 * 60_000;

const LAYOUT: HypnogramLayout = {
  lanes: ["AWAKE", "REM", "CORE", "DEEP"],
  spans: [{ stage: "CORE", lane: 1, x1: FROM, x2: TO }],
} as unknown as HypnogramLayout;

function line(
  key: string,
  color: string,
  unit: string,
  values: Array<[number, number]>,
): HypnogramOverlayLine {
  return {
    key,
    label: key,
    color,
    unit,
    maxBridgeMinutes: 20,
    points: values.map(([minute, value]) => ({
      at: new Date(FROM + minute * 60_000).toISOString(),
      value,
    })),
    format: (v) => `${Math.round(v)} ${unit}`,
    formatTick: (v) => String(Math.round(v)),
  };
}

const PULSE = line(
  "pulse",
  "var(--foreground)",
  "bpm",
  Array.from({ length: 90 }, (_, i) => [i * 5, 52 + (i % 9)]),
);
const SPO2 = line("spo2", "var(--chart-5)", "%", [
  [120, 94],
  [155, 97],
  [170, 96],
]);

function render(lines: HypnogramOverlayLine[]) {
  renderToStaticMarkup(
    <SleepHypnogramChart
      layout={LAYOUT}
      fromMs={FROM}
      toMs={TO}
      timeZone="UTC"
      stageLabels={{
        AWAKE: "Awake",
        REM: "REM",
        CORE: "Core",
        DEEP: "Deep",
        IN_BED: "In bed",
        ASLEEP: "Asleep",
      }}
      formatTime={(ms) => new Date(ms).toISOString().slice(11, 16)}
      ariaLabel="Night"
      overlay={
        lines.length > 0
          ? { gridFromMs: FROM, bucketMs: BUCKET, lines }
          : undefined
      }
    />,
  );
  return yAxisProps.filter((p) => p.orientation === "right");
}

beforeEach(() => {
  yAxisProps.length = 0;
});

describe("SleepHypnogramChart overlay scales", () => {
  it("draws no right axis without a line", () => {
    expect(render([])).toHaveLength(0);
  });

  it("gives one line one axis, in its colour, with round ticks and its unit", () => {
    const axes = render([PULSE]);
    expect(axes).toHaveLength(1);
    const axis = axes[0]!;
    expect(axis.yAxisId).toBe("pulse");
    expect(axis.hide).toBeUndefined();
    expect(axis.tick).toMatchObject({ fill: "var(--foreground)" });
    const ticks = axis.ticks as number[];
    expect(ticks.length).toBeGreaterThanOrEqual(2);
    expect(ticks.length).toBeLessThanOrEqual(3);
    const [lo, hi] = axis.domain as [number, number];
    for (const t of ticks) {
      expect(Number.isInteger(t)).toBe(true);
      expect(t).toBeGreaterThanOrEqual(lo);
      expect(t).toBeLessThanOrEqual(hi);
    }
    const format = axis.tickFormatter as (v: number) => string;
    expect(format(ticks.at(-1)!)).toBe(`${ticks.at(-1)} bpm`);
    expect(format(ticks[0]!)).toBe(String(ticks[0]));
  });

  it("gives two lines two axes, the first chosen next to the plot", () => {
    const axes = render([PULSE, SPO2]);
    expect(axes.map((a) => a.yAxisId)).toEqual(["pulse", "spo2"]);
    expect(axes[1]!.tick).toMatchObject({ fill: "var(--chart-5)" });
  });
});
