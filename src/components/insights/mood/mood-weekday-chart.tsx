"use client";

import { useWeekStart } from "@/hooks/use-week-start";
import { weekdayName, weekdayOrder } from "@/lib/i18n/weekdays";
import {
  Bar,
  BarChart,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { moodScaleColor } from "@/lib/mood/scale-color";
import { richTooltipContent } from "@/components/charts/chart-tooltip";

/**
 * v1.8.5 — average mood per weekday (Monday-aligned).
 *
 * One bar per weekday over the average daily-mean mood, with the
 * best/worst day called out below the chart. Empty weekdays (no data)
 * render as a zero-height bar so the seven-column rhythm stays intact.
 */

export interface MoodWeekdayRow {
  /** 0 = Monday … 6 = Sunday. */
  weekday: number;
  avgScore: number | null;
  count: number;
}

const WEEKDAY_LABEL_KEYS = [
  "charts.weekdaysFull.mon",
  "charts.weekdaysFull.tue",
  "charts.weekdaysFull.wed",
  "charts.weekdaysFull.thu",
  "charts.weekdaysFull.fri",
  "charts.weekdaysFull.sat",
  "charts.weekdaysFull.sun",
] as const;

export function MoodWeekdayChart({
  weekday,
  extremes,
}: {
  weekday: MoodWeekdayRow[];
  /** Best and worst weekday as the server judged them, or null. */
  extremes: { best: number; worst: number } | null;
}) {
  const { t, locale } = useTranslations();
  const nf = useFormatters();

  // Columns from the reader's first day of the week (#1809).
  const firstDay = useWeekStart();
  const ordered = weekdayOrder(firstDay).flatMap((iso) =>
    weekday
      .filter((row) => row.weekday === iso - 1)
      .map((row) => ({ ...row, tick: weekdayName(locale, iso, "short") })),
  );
  const data = ordered.map((row) => ({
    weekday: row.weekday,
    label: t(WEEKDAY_LABEL_KEYS[row.weekday]),
    value: row.avgScore ?? 0,
    avgScore: row.avgScore,
    count: row.count,
  }));

  return (
    <div className="space-y-2">
      {/* v1.15.14 — bounded compact height (was `aspect-[3/2] min-h-[160px]`,
          which derived its height off the full card width and ballooned on a
          wide viewport). A fixed band keeps it a tidy card matching the
          distribution sibling. */}
      <div className="h-[clamp(120px,26vh,150px)] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            margin={{ top: 8, right: 12, bottom: 8, left: 0 }}
          >
            <XAxis
              dataKey="label"
              // v1.15.14 — theme-aware axis text (see mood-distribution-chart).
              // `--dracula-fg` was white-on-white on the light-mode card; switch
              // to the shared `--muted-foreground` axis-tick token. Bar mood
              // hues route through semantic tokens (see `moodScaleColor`);
              // dark mode is unchanged.
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              stroke="var(--muted-foreground)"
              interval={0}
              // Seven full names run into each other on a phone; the tooltip
              // keeps them.
              tickFormatter={(_label, index: number) =>
                ordered[index]?.tick ?? ""
              }
            />
            <YAxis
              domain={[1, 5]}
              ticks={[1, 2, 3, 4, 5]}
              // v1.15.14 — theme-aware axis text (see mood-distribution-chart).
              // `--dracula-fg` was white-on-white on the light-mode card; switch
              // to the shared `--muted-foreground` axis-tick token. Bar mood
              // hues route through semantic tokens (see `moodScaleColor`);
              // dark mode is unchanged.
              tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
              stroke="var(--muted-foreground)"
              width={24}
            />
            {/* v1.15.14 — calmer target guide: a muted comment-grey dashed
                line instead of the bright green, so it reads as a quiet
                reference rather than competing with the bars. */}
            <ReferenceLine
              y={3.5}
              stroke="var(--muted-foreground)"
              strokeDasharray="3 3"
              strokeOpacity={0.6}
            />
            <Tooltip
              cursor={{ fill: "var(--secondary)", opacity: 0.4 }}
              content={richTooltipContent({
                formatter: (_value, _name, item) => {
                  const payload = item.payload as
                    { avgScore: number | null; count: number } | undefined;
                  if (!payload || payload.avgScore == null) {
                    return [t("insights.mood.weekdayNoData"), ""];
                  }
                  return [
                    `${nf.number(payload.avgScore, 1)} (${payload.count})`,
                    t("insights.mood.weekdayTitle"),
                  ];
                },
                color: (item) => {
                  const score = (
                    item.payload as { avgScore: number | null } | undefined
                  )?.avgScore;
                  return score == null
                    ? "var(--secondary)"
                    : moodScaleColor(score);
                },
              })}
            />
            {/* v1.19.0 — bars paint at full saturation in their level colour;
                the earlier muted tint read as a rendering glitch. */}
            <Bar dataKey="value" radius={[3, 3, 0, 0]}>
              {data.map((row) => (
                <Cell
                  key={row.weekday}
                  fill={
                    row.avgScore == null
                      ? "var(--secondary)"
                      : moodScaleColor(row.avgScore)
                  }
                />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      {extremes && (
        <p className="text-muted-foreground text-xs">
          {t("insights.mood.weekdayBestWorst", {
            best: t(WEEKDAY_LABEL_KEYS[extremes.best]),
            worst: t(WEEKDAY_LABEL_KEYS[extremes.worst]),
          })}
        </p>
      )}
    </div>
  );
}
