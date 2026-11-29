"use client";

import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  XAxis,
  YAxis,
} from "recharts";

import { useFormatters } from "@/lib/i18n/context";
import { shiftDateKey } from "@/lib/tz/format";

/**
 * The score page's course: one bar per day of the window, the picked day in
 * full ink and every other day muted, two dashed lines at the band floors
 * the server serves and a solid one at 100. Tapping a bar picks its day.
 *
 * Monochrome on purpose: a bar is a day, not a verdict, so it carries no
 * band colour (the ring above it does). A day without a score leaves its
 * slot empty rather than drawing a zero.
 */

export interface ScoreDayBarsProps {
  /** The window's scored days, oldest first. */
  days: ReadonlyArray<{ day: string; value: number }>;
  /** First and last day of the window drawn (`YYYY-MM-DD`). */
  from: string;
  to: string;
  /** The picked day. */
  selected: string;
  onSelect: (day: string) => void;
  /** The band floors to draw (served criteria), e.g. 70 and 50. */
  floors: readonly number[];
  /** The top of the scale (the served criteria's best range ends there). */
  ceiling: number | null;
  /** The chart's accessible name. */
  label: string;
}

interface Row {
  day: string;
  value: number | null;
}

const MARGIN = { top: 8, right: 4, bottom: 0, left: 0 } as const;
const AXIS_TICK = { fontSize: 11, fill: "var(--muted-foreground)" } as const;

/** The lowest value drawn: 40, or lower when a day or a floor sits below it. */
function domainMin(values: readonly number[], floors: readonly number[]) {
  const lowest = Math.min(40, ...values, ...floors.map((f) => f - 10));
  return Math.max(0, Math.floor(lowest / 10) * 10);
}

export function ScoreDayBars({
  days,
  from,
  to,
  selected,
  onSelect,
  floors,
  ceiling,
  label,
}: ScoreDayBarsProps) {
  const fmt = useFormatters();
  const rows = useMemo<Row[]>(() => {
    const byDay = new Map(days.map((d) => [d.day, d.value]));
    const out: Row[] = [];
    for (let day = from; day <= to; day = shiftDateKey(day, 1)) {
      out.push({ day, value: byDay.get(day) ?? null });
    }
    return out;
  }, [days, from, to]);

  const min = domainMin(
    days.map((d) => d.value),
    floors,
  );
  // Five labels across a month (every seventh day and the last), every day
  // across a week.
  const ticks =
    rows.length > 7
      ? [0, 7, 14, 21, rows.length - 1]
          .filter((i) => i < rows.length)
          .map((i) => rows[i]!.day)
      : rows.map((r) => r.day);

  return (
    <div
      data-slot="score-day-bars"
      data-days={rows.length}
      className="h-48 w-full touch-pan-y md:h-56"
    >
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={rows}
          margin={MARGIN}
          barCategoryGap="28%"
          accessibilityLayer
          aria-label={label}
          onClick={(state) => {
            const index = state?.activeTooltipIndex;
            const row =
              typeof index === "number"
                ? rows[index]
                : typeof index === "string"
                  ? rows[Number(index)]
                  : undefined;
            if (row && row.value !== null) onSelect(row.day);
          }}
        >
          <CartesianGrid
            vertical={false}
            horizontal={false}
            stroke="var(--border)"
          />
          <XAxis
            dataKey="day"
            ticks={ticks}
            interval={0}
            tickFormatter={(day: string) => fmt.dateShortSmartCalendar(day)}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            tickMargin={8}
          />
          <YAxis
            domain={[min, ceiling ?? "auto"]}
            ticks={ceiling === null ? undefined : [...floors, ceiling]}
            tick={AXIS_TICK}
            tickLine={false}
            axisLine={false}
            width={28}
            tickMargin={6}
            allowDataOverflow
          />
          {ceiling === null ? null : (
            <ReferenceLine y={ceiling} stroke="var(--border)" />
          )}
          {floors.map((floor) => (
            <ReferenceLine
              key={floor}
              y={floor}
              stroke="var(--border)"
              strokeDasharray="3 4"
            />
          ))}
          <Bar
            dataKey="value"
            radius={[2, 2, 0, 0]}
            isAnimationActive={false}
            cursor="pointer"
          >
            {rows.map((row) => (
              <Cell
                key={row.day}
                data-day={row.day}
                data-selected={row.day === selected ? "true" : undefined}
                fill="var(--chart-1)"
                fillOpacity={row.day === selected ? 1 : 0.28}
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
