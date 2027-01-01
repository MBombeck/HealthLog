"use client";

import { useMemo } from "react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import {
  ChartDayFooter,
  OPEN_DAY_LINE,
  dayAnchor,
  useChartDayLinks,
} from "@/components/day/chart-day-links";
import { CHART_HEIGHT_PX } from "@/lib/charts/constants";
import { prefersReducedMotion } from "@/lib/charts/reduced-motion";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import type {
  NutrientChartBucket,
  NutrientChartPoint,
} from "@/lib/nutrients/chart-points";
import { formatNutrientAmount } from "@/lib/nutrients/format-amount";

import { ChartDataTable } from "./chart-data-table";
import { RichChartTooltip, type RichTooltipRow } from "./chart-tooltip";

/**
 * The bar chart of the nutrients page and its detail pages. One bar per day,
 * or per week or month on a long "All" range (`chart-points.ts`, the mean per
 * logged day). A missing day draws nothing; a logged zero draws a 2 px stroke
 * on the baseline, so "nothing recorded" and "recorded as none" never look
 * alike. An optional dashed line at the target or reference; no attainment
 * colouring (ui-standards.md: the value stays foreground, the bar and the
 * line ARE the context). `signed` draws a balance around a zero line.
 * Registered in `src/components/charts/chart-runtime.ts`; never import
 * recharts at the call site.
 */

interface NutrientDailyBarChartProps {
  points: ReadonlyArray<NutrientChartPoint>;
  bucket: NutrientChartBucket;
  unit: string;
  /** Already-localised tooltip row label (e.g. "Water"). */
  valueLabel: string;
  /** Optional dashed line (target or reference). */
  referenceValue?: number | null;
  /** A balance: bars above and below a zero line, signed values. */
  signed?: boolean;
  /** Further tooltip rows for a day (the balance's intake and use). */
  extraRows?: (key: string) => RichTooltipRow[];
  /**
   * Each day's bar opens its day, through the doors every day-linked chart
   * has. Day bars only; a week or month is not a day.
   */
  dayLinks?: boolean;
}

/**
 * An axis that ends on a round step: ticks at 1, 2 or 5 times a power of ten.
 * Left to itself the chart split `max × 1.15` into even fractions, and the
 * one-decimal labels of a small amount (alcohol in grams) came out as
 * 0 / 0.2 / 0.3 / 0.5.
 */
export function niceAxis(top: number): {
  yDomain: [number, number];
  yTicks: number[];
} {
  const rough = top / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step =
    [1, 2, 5, 10].map((m) => m * power).find((v) => v >= rough) ?? 10 * power;
  const count = Math.max(1, Math.ceil(top / step - 1e-9));
  const yTicks = Array.from(
    { length: count + 1 },
    // Rounded so 3 × 0.1 is 0.3 and not 0.30000000000000004.
    (_, i) => Math.round(i * step * 1e6) / 1e6,
  );
  return { yDomain: [0, yTicks[count]], yTicks };
}

const BAR_COLOR = "var(--chart-4)";

export function NutrientDailyBarChart({
  points,
  bucket,
  unit,
  valueLabel,
  referenceValue,
  signed = false,
  extraRows,
  dayLinks = false,
}: NutrientDailyBarChartProps) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const formatAmount = (value: number) =>
    `${signed && value > 0 ? "+" : ""}${formatNutrientAmount(fmt, value)}`;
  const label = (key: string) =>
    bucket === "month"
      ? fmt.monthYearShort(`${key}T12:00:00Z`)
      : fmt.dateShortSmartCalendar(key);

  const { yDomain, yTicks } = useMemo(() => {
    const values = points.map((p) => Math.abs(p.amount ?? 0));
    if (referenceValue != null) values.push(referenceValue);
    const max = values.length > 0 ? Math.max(...values) : 0;
    const axis = niceAxis(max > 0 ? max * 1.15 : 1);
    if (!signed) return axis;
    const top = axis.yDomain[1];
    return {
      yDomain: [-top, top] as [number, number],
      yTicks: [
        ...axis.yTicks
          .slice(1)
          .reverse()
          .map((v) => -v),
        ...axis.yTicks,
      ],
    };
  }, [points, referenceValue, signed]);

  const animate = !prefersReducedMotion();
  const barColor = BAR_COLOR;
  const linked = dayLinks && bucket === "day";

  const chartDays = useChartDayLinks({
    enabled: linked,
    days: points.map((p) =>
      p.amount !== null && p.amount !== 0 ? p.key : null,
    ),
    focusFor: (index) => {
      const point = points[index];
      return point && point.amount !== null
        ? { label: valueLabel, value: formatAmount(point.amount), unit }
        : null;
    },
  });
  const logged = points.filter((p) => p.amount !== null);
  // `day` carries the bucket's first day: the axis runs over days.
  const data = points.map((p) => ({
    ...p,
    day: p.key,
    value: p.amount ?? undefined,
  }));

  return (
    <>
      <div
        data-slot="chart-plot"
        data-bucket={bucket}
        {...chartDays.plotProps}
        className={chartDays.plotClassName}
      >
        <ResponsiveContainer width="100%" height={CHART_HEIGHT_PX}>
          <ComposedChart
            data={data}
            margin={{ top: 8, right: 12, bottom: 4, left: 0 }}
            onClick={chartDays.onChartClick}
          >
            <CartesianGrid
              strokeDasharray="3 3"
              stroke="var(--border)"
              vertical={false}
            />
            <XAxis
              dataKey="day"
              tickFormatter={label}
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              stroke="var(--border)"
              minTickGap={24}
            />
            <YAxis
              domain={yDomain}
              ticks={yTicks}
              tickFormatter={(value: number) =>
                formatNutrientAmount(fmt, value)
              }
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              stroke="var(--border)"
              width={44}
            />
            {signed ? (
              <ReferenceLine
                y={0}
                stroke="var(--muted-foreground)"
                strokeOpacity={0.6}
              />
            ) : null}
            {referenceValue != null ? (
              <ReferenceLine
                y={referenceValue}
                stroke="var(--muted-foreground)"
                strokeOpacity={0.6}
                strokeDasharray="4 4"
              />
            ) : null}
            {chartDays.openIndex !== undefined ? (
              <ReferenceLine
                x={points[chartDays.openIndex]?.key}
                {...OPEN_DAY_LINE}
              />
            ) : null}
            <Tooltip
              {...chartDays.tooltipProps}
              cursor={{ fill: "var(--muted)", opacity: 0.4 }}
              content={(props) => {
                const payload = props.payload as
                  ReadonlyArray<{ payload?: NutrientChartPoint }> | undefined;
                const point = payload?.[0]?.payload;
                if (!props.active || !point || point.amount === null) {
                  return <RichChartTooltip active={false} rows={[]} />;
                }
                const rows: RichTooltipRow[] = [
                  {
                    name:
                      bucket === "day"
                        ? valueLabel
                        : t("nutrients.summary.mean", { value: valueLabel }),
                    value: `${formatAmount(point.amount)} ${unit}`,
                    color: barColor,
                  },
                  ...(extraRows?.(point.key) ?? []),
                ];
                if (bucket !== "day") {
                  rows.push({
                    name: t("nutrients.detail.logged"),
                    value: t("nutrients.summary.days", { count: point.count }),
                    color: "var(--muted-foreground)",
                  });
                }
                return (
                  <RichChartTooltip
                    active
                    label={label(point.key)}
                    rows={rows}
                    action={chartDays.tooltipAction(
                      // By key: the chart draws copies of the points.
                      points.findIndex((p) => p.key === point.key),
                    )}
                  />
                );
              }}
            />
            <Bar
              dataKey="value"
              fill={barColor}
              isAnimationActive={animate}
              shape={nutrientBarShape}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {linked ? (
        <ChartDayFooter
          links={chartDays}
          points={points.map((p) => ({ timestamp: dayAnchor(p.key) }))}
          axis="band"
          // The y axis (44) on the left, the margin (12) on the right.
          insetLeft={44}
          insetRight={12}
        />
      ) : null}
      {chartDays.active && linked && logged.length > 0 ? (
        <ChartDataTable
          points={logged.map((p) => ({
            date: p.key,
            timestamp: dayAnchor(p.key),
            amount: p.amount as number,
          }))}
          columns={[{ key: "amount", label: valueLabel }]}
          unit={unit}
          formatValue={(value) => formatAmount(value)}
          formatDate={(date) => fmt.dateShortSmartCalendar(date)}
          bucket="day"
          metricLabel={valueLabel}
          dayLinks
        />
      ) : null}
    </>
  );
}

/**
 * One bar: nothing for a missing day, a 2 px stroke in ink on the zero line
 * for a logged zero, else a bar rounded on the end away from zero.
 */
function nutrientBarShape(props: unknown) {
  const { x, y, width, height, payload } = props as {
    x: number;
    y: number;
    width: number;
    height: number;
    payload: NutrientChartPoint;
  };
  if (payload.amount === null) return <g />;
  if (payload.amount === 0) {
    return (
      <rect
        data-slot="nutrient-zero-mark"
        x={x}
        y={y + height - 1}
        width={width}
        height={2}
        fill="var(--foreground)"
      />
    );
  }
  const top = height < 0 ? y + height : y;
  const h = Math.abs(height);
  const r = Math.min(2, h / 2, width / 2);
  const d =
    payload.amount > 0
      ? `M${x},${top + h} L${x},${top + r} Q${x},${top} ${x + r},${top} L${x + width - r},${top} Q${x + width},${top} ${x + width},${top + r} L${x + width},${top + h} Z`
      : `M${x},${top} L${x + width},${top} L${x + width},${top + h - r} Q${x + width},${top + h} ${x + width - r},${top + h} L${x + r},${top + h} Q${x},${top + h} ${x},${top + h - r} Z`;
  return <path d={d} fill={BAR_COLOR} />;
}
