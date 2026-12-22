"use client";

import { dayAnchor } from "@/components/day/chart-day-links";
import { OPEN_DAY_CELL, useHeatmapDay } from "@/components/day/heatmap-day";
import { useCalendarDate } from "@/hooks/use-calendar-date";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { ChartDataTable } from "./chart-data-table";
import { useState, useMemo, useEffect, useRef } from "react";
import { useDisplayTimezone, useTranslations } from "@/lib/i18n/context";
import { heatmapDays } from "@/lib/charts/heatmap-days";
import { useWeekStart } from "@/hooks/use-week-start";

import { weekdayName, weekdayOrder } from "@/lib/i18n/weekdays";
import { ChartDotLegend } from "./chart-dot-legend";

interface DailyData {
  expected: number;
  taken: number;
  skipped: number;
  onTime?: number;
  late?: number;
  veryLate?: number;
}

interface ComplianceHeatmapProps {
  dailyCompliance: Record<string, DailyData>;
  days?: number;
  stretch?: boolean;
}

const CELL_SIZE = 18;
const GAP = 3;
// v1.4.27 — cell-floor so the static heatmap never paints
// below the touch-friendly 14 px square on narrow viewports. The
// stretch branch computes an adaptive size; both branches clamp here.
const CELL_FLOOR_PX = 14;
// v1.15.3 — cell-ceiling for the stretch branch. With a short window (a
// single medication / few covered weeks → only ~5 columns) the adaptive
// `containerWidth / weeks` cell ballooned to fill a wide card, and since the
// grid is square the SVG height (`7 * cellSize + 6 * GAP`) blew up to ~3× the
// neighbouring tiles. Capping the cell keeps the grid dense + left-aligned
// (extra width is whitespace) so the heatmap holds the tile-height rhythm:
// height ≈ 18 + 7·22 + 6·3 = 190 px, in line with the surrounding tiles.
const CELL_CEIL_PX = 22;

/**
 * The doses a day's rate is over: expected minus the deliberate skips, the
 * medication card's rule (taken over taken plus missed). A day whose doses
 * were all skipped has nothing to score.
 */
function scoredDoses(data: DailyData): number {
  return Math.max(0, data.expected - data.skipped);
}

/** The day's rate in percent, or undefined with nothing to score. */
export function complianceDayRate(data: DailyData): number | undefined {
  const scored = scoredDoses(data);
  if (scored === 0) return undefined;
  return Math.min(100, Math.round((data.taken / scored) * 100));
}

export function complianceDayColor(data: DailyData): string {
  // Nothing due, or every due dose deliberately skipped: no adherence to
  // colour, so the cell reads as a day without doses rather than missed.
  if (data.expected === 0 || scoredDoses(data) === 0) {
    return "var(--secondary)";
  }

  const taken = data.taken;
  const missed = Math.max(0, data.expected - taken - data.skipped);
  if (taken === 0) return "var(--scale-low)";

  // When timing data is available, use it for color selection
  const hasTimingData =
    data.onTime !== undefined ||
    data.late !== undefined ||
    data.veryLate !== undefined;

  if (hasTimingData) {
    const veryLate = data.veryLate ?? 0;
    const late = data.late ?? 0;

    // v1.4.34 — the v1.4.33 `looksClassifierBug` fallthrough is
    // gone because the root cause is fixed: `classifyIntakeTiming` now
    // routes proactive logs into the `early` bucket (counted as
    // compliant by the API) instead of flushing them to `very_late`.
    // Any missed doses → red
    if (missed > 0) return "var(--scale-low)";
    // Any very late → deep orange
    if (veryLate > 0) return "var(--scale-mid-low)";
    // Any late → yellow
    if (late > 0) return "var(--scale-mid)";
    // All on time (incl. early) → green
    return "var(--scale-good)";
  }

  // Fallback: rate-based coloring when no timing data is supplied.
  const rate = complianceDayRate(data) ?? 0;
  if (rate >= 100) return "var(--scale-good)";
  if (rate >= 50) return "var(--scale-mid)";
  if (rate > 0) return "var(--scale-mid-low)";
  return "var(--scale-low)";
}

export function ComplianceHeatmap({
  dailyCompliance,
  days = 90,
  stretch = false,
}: ComplianceHeatmapProps) {
  const { t, locale } = useTranslations();
  const firstDay = useWeekStart();
  const timeZone = useDisplayTimezone();
  // Day keys are calendar dates ("YYYY-MM-DD"), read as such in every zone.
  // A noon-UTC instant formatted in the reader's zone was a day late from
  // UTC+12 to UTC+14.
  const formatDay = useCalendarDate();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  // v1.42 — the cells are doors to their days, the same doors every chart
  // has: a click (fine pointer), the pinned tooltip's button (touch), a
  // dashed outline on the open day, and the data table for the keyboard.
  const heatmapDay = useHeatmapDay(containerRef);

  // Every other row is named (first, third, fifth, seventh), as before.
  const WEEKDAY_LABELS = useMemo(
    () =>
      weekdayOrder(firstDay).map((day, i) =>
        i % 2 === 0 ? weekdayName(locale, day, "short") : "",
      ),
    [locale, firstDay],
  );
  useEffect(() => {
    if (!stretch) return;
    const element = containerRef.current;
    if (!element) return;

    const updateWidth = () => {
      setContainerWidth(element.clientWidth);
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(element);

    return () => {
      observer.disconnect();
    };
  }, [stretch]);

  const { cells, weeks, monthMarkers } = useMemo(() => {
    const MONTH_LABELS = [
      t("charts.months.jan"),
      t("charts.months.feb"),
      t("charts.months.mar"),
      t("charts.months.apr"),
      t("charts.months.may"),
      t("charts.months.jun"),
      t("charts.months.jul"),
      t("charts.months.aug"),
      t("charts.months.sep"),
      t("charts.months.oct"),
      t("charts.months.nov"),
      t("charts.months.dec"),
    ];
    const cellList: Array<{
      dateKey: string;
      col: number;
      row: number;
      color: string;
      data: DailyData;
    }> = [];

    // Oldest to newest, one entry per local day in the user's zone.
    const dates = heatmapDays(new Date(), timeZone, days, firstDay);
    const firstDow = dates[0]?.dow ?? 0;

    let col = 0;
    const markers: Array<{ col: number; label: string }> = [];
    let lastMonth = -1;

    for (let i = 0; i < dates.length; i++) {
      const { dateKey, dow, month } = dates[i];
      const currentCol = Math.floor((i + firstDow) / 7);
      const row = dow;
      const data = dailyCompliance[dateKey] ?? {
        expected: 0,
        taken: 0,
        skipped: 0,
      };

      // Track month boundaries
      if (month !== lastMonth) {
        markers.push({ col: currentCol, label: MONTH_LABELS[month] });
        lastMonth = month;
      }

      cellList.push({
        dateKey,
        col: currentCol,
        row,
        color: complianceDayColor(data),
        data,
      });

      col = Math.max(col, currentCol);
    }

    return { cells: cellList, weeks: col + 1, monthMarkers: markers };
  }, [dailyCompliance, days, t, timeZone, firstDay]);

  const activeDays = cells.filter((cell) => cell.data.expected > 0).length;
  const summaryLabel =
    cells.length === 0 || activeDays === 0
      ? t("charts.a11y.complianceHeatmapEmpty")
      : t("charts.a11y.complianceHeatmap", {
          start: formatDay(cells[0].dateKey),
          end: formatDay(cells[cells.length - 1].dateKey),
          days: activeDays,
        });

  const labelWidth = stretch ? 0 : 76;
  const headerHeight = 18;
  // v1.4.27 — clamp the stretch-branch adaptive cell to the
  // 14 px floor so the heatmap stays tap-friendly when the container
  // narrows. Static (non-stretch) instances use the canonical 18 px.
  const cellSize =
    stretch && containerWidth > 0
      ? Math.min(
          CELL_CEIL_PX,
          Math.max(
            CELL_FLOOR_PX,
            (containerWidth - labelWidth - Math.max(0, weeks - 1) * GAP) /
              Math.max(weeks, 1),
          ),
        )
      : CELL_SIZE;
  const step = cellSize + GAP;
  const svgWidth = labelWidth + weeks * cellSize + Math.max(0, weeks - 1) * GAP;
  const svgHeight = headerHeight + 7 * cellSize + 6 * GAP;

  // Per-day text for the pointer tooltip; the data table below the grid
  // carries each active day's rate.
  const describeCell = (cell: (typeof cells)[number]): string => {
    const rate = complianceDayRate(cell.data);
    const hasTimingData =
      cell.data.onTime !== undefined ||
      cell.data.late !== undefined ||
      cell.data.veryLate !== undefined;
    const timingInfo = hasTimingData
      ? ` | ${cell.data.onTime ?? 0} ${t("charts.heatmapOnTime")}, ${cell.data.late ?? 0} ${t("charts.heatmapLate")}, ${cell.data.veryLate ?? 0} ${t("charts.heatmapVeryLate")}`
      : "";
    const rateInfo = rate === undefined ? "" : ` (${rate}%)`;
    return `${formatDay(cell.dateKey)}: ${cell.data.taken}/${scoredDoses(cell.data)}${rateInfo}${timingInfo}`;
  };
  // Only days that carried a scheduled or taken dose go into the data
  // table; empty days are covered by the aggregate summary on the SVG.
  const activeCells = cells.filter(
    (cell) => cell.data.expected > 0 || cell.data.taken > 0,
  );

  return (
    <div className={`relative ${stretch ? "w-full" : ""}`} ref={containerRef}>
      {/* v1.4.27 — `overflow-x-auto` on `<sm` so the heatmap
          horizontal-scrolls inside its card instead of compressing the
          cells below the touch floor. The stretch branch already
          paints to container width on `>=sm`, so the scroll branch
          only kicks in for the non-stretch (static 18 px cell) case
          when the parent column is narrower than `weeks * 21 px`. */}
      <div
        className={
          stretch
            ? "w-full overflow-x-auto sm:w-full sm:overflow-visible"
            : "overflow-x-auto"
        }
      >
        <svg
          width={svgWidth}
          height={svgHeight}
          role="img"
          aria-label={summaryLabel}
          // v1.15.3 — `max-w-full` (not `w-full`) so a short window keeps its
          // natural, square, left-aligned grid (the capped cells already size
          // off `containerWidth`, so a full window still fills the row) rather
          // than CSS-stretching ~5 columns of capped cells into wide rectangles.
          className={stretch ? "block max-w-full" : "block"}
          {...heatmapDay.svgProps}
        >
          {/* Month labels */}
          {monthMarkers.map((m, i) => (
            <text
              key={i}
              x={labelWidth + m.col * step}
              y={11}
              className="fill-muted-foreground"
              fontSize={10}
            >
              {m.label}
            </text>
          ))}

          {/* Weekday labels */}
          {!stretch &&
            WEEKDAY_LABELS.map(
              (label, i) =>
                label && (
                  <text
                    key={i}
                    x={labelWidth - 6}
                    y={headerHeight + i * step + cellSize * 0.65}
                    textAnchor="end"
                    className="fill-muted-foreground"
                    fontSize={10}
                  >
                    {label}
                  </text>
                ),
            )}

          {/* Cells — v1.4.27 MB7 / CF-10: tap-to-pin tooltip in
              parallel with the existing hover affordance. Mouse + pen
              users keep `onPointerEnter` / `onPointerLeave`; touch
              users tap the cell to pin and tap outside (or another
              cell) to move/clear. `pointerType === "touch"` discriminates
              so a hover dismiss never wipes a pinned tooltip. */}
          {cells.map((cell) => (
            <rect
              key={cell.dateKey}
              x={labelWidth + cell.col * step}
              y={headerHeight + cell.row * step}
              width={cellSize}
              height={cellSize}
              rx={2}
              fill={cell.color}
              // The per-day values reach
              // assistive tech through the data table below the grid, not
              // through the rects: a cell subtree nested under the SVG's
              // `role="img"` is pruned from the a11y tree, and per-cell tab
              // stops would flood the keyboard order on a year-long grid.
              // The rects stay a pure pointer affordance.
              {...heatmapDay.cellProps({
                dateKey: cell.dateKey,
                hasEntry: cell.data.expected > 0 || cell.data.taken > 0,
                describe: () => describeCell(cell),
              })}
            />
          ))}
          {cells
            .filter((cell) => cell.dateKey === heatmapDay.openKey)
            .map((cell) => (
              <rect
                key={`open-${cell.dateKey}`}
                data-slot="heatmap-open-day"
                x={labelWidth + cell.col * step - 1.5}
                y={headerHeight + cell.row * step - 1.5}
                width={cellSize + 3}
                height={cellSize + 3}
                rx={3}
                pointerEvents="none"
                {...OPEN_DAY_CELL}
              />
            ))}
        </svg>
      </div>

      {heatmapDay.tooltipNode}

      <ChartDotLegend
        style={{ marginLeft: stretch ? 0 : labelWidth }}
        items={[
          { color: "var(--scale-good)", label: t("charts.legendOnTime") },
          { color: "var(--scale-mid)", label: t("charts.legendLate") },
          { color: "var(--scale-mid-low)", label: t("charts.legendVeryLate") },
          { color: "var(--scale-low)", label: t("charts.legendMissed") },
        ]}
      />
      {activeCells.length > 0 ? (
        <>
          {/* The keyboard and screen-reader way to each active day's doses,
              and to the day itself. */}
          <ChartDataTable
            points={activeCells.map((cell) => ({
              date: cell.dateKey,
              timestamp: dayAnchor(cell.dateKey),
              taken: cell.data.taken,
              expected: scoredDoses(cell.data),
              rate: complianceDayRate(cell.data),
            }))}
            columns={[
              { key: "taken", label: t("medications.dose.state.taken") },
              { key: "expected", label: t("doctorReport.colExpected") },
              {
                key: "rate",
                label: t("medications.compliance"),
                format: (value) => `${value} %`,
              },
            ]}
            formatValue={(value) => String(value)}
            formatDate={(date) => formatDay(dateOnlyKey(date))}
            bucket="day"
            metricLabel={t("insights.medicationCompliance")}
            dayLinks
          />
        </>
      ) : null}
    </div>
  );
}
