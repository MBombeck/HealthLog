"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ReferenceArea,
} from "recharts";

import { useAuth } from "@/hooks/use-auth";
import { apiGet } from "@/lib/api/api-fetch";
import { queryKeys } from "@/lib/query-keys";
import { useTranslations, useFormatters } from "@/lib/i18n/context";
import { userDayKey, shiftDateKey, DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { TileHeader } from "@/components/insights/tile-header";
import { DayLink } from "@/components/day/day-link";
import { Button } from "@/components/ui/button";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { Skeleton } from "@/components/ui/skeleton";
import { axisUnitSuffix } from "@/lib/charts/axis-unit";
import { niceAxis } from "@/lib/charts/nice-axis";
import {
  BUCKET_MINUTES,
  type IntradayHrBucket,
  type IntradayResolution,
  type TensionWindow,
} from "@/lib/analytics/intraday-pulse";
import { ChartEmptyState } from "@/components/charts/chart-empty-state";
import { richTooltipContent } from "@/components/charts/chart-tooltip";

/**
 * Slim DTO the intraday routes return (type-only — no server code bundled).
 * The SpO2 / HRV read (`/api/insights/intraday`) carries no baseline or
 * tension and names the type it charted.
 */
interface IntradayPulseDto {
  dateKey: string;
  bucketMinutes: number;
  series: IntradayHrBucket[];
  baseline?: number | null;
  tension?: TensionWindow | null;
  resolution: IntradayResolution;
  type?: string | null;
}

/** Which readings the chart draws. */
export type IntradayChartMetric = "pulse" | "spo2" | "hrv";

const METRIC_VIEW: Record<
  IntradayChartMetric,
  {
    unit: string;
    /** A ceiling the axis never passes: saturation is a share of 100. */
    max?: number;
    title: string;
    empty: string;
    label: string;
  }
> = {
  pulse: {
    unit: "bpm",
    title: "insights.intradayPulse.title",
    empty: "insights.intradayPulse.empty",
    label: "charts.pulse",
  },
  spo2: {
    unit: "%",
    max: 100,
    title: "insights.intradayVital.spo2.title",
    empty: "insights.intradayVital.spo2.empty",
    label: "insights.intradayVital.spo2.label",
  },
  hrv: {
    unit: "ms",
    title: "insights.intradayVital.hrv.title",
    empty: "insights.intradayVital.hrv.empty",
    label: "insights.intradayVital.hrv.label",
  },
};

/** Minutes-since-midnight → "HH:mm" wall-clock label. */
function minuteLabel(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

const AXIS_TICKS = [0, 360, 720, 1080, 1440];

/**
 * The intraday pulse "shape of the day" layer inside the pulse insight.
 *
 * Charts one local day's 10-minute mean heart rate (computed on demand from
 * raw), with the personal resting baseline drawn as a reference line and any
 * detected elevated-at-rest ("tension") window softly shaded. Copy is cautious
 * and non-diagnostic — "possible tension", never a stress score. Empty / no-
 * baseline days render an honest one-liner rather than an empty grid.
 *
 * The area never interpolates across a gap of missing buckets — `chartData`
 * is a full-day grid with `null` for every absent bucket and the `Area`
 * renders with `connectNulls={false}`, so a handful of spot readings shows
 * as isolated points rather than a fabricated smooth curve. Whenever that
 * produces a visible break, a small "based on N readings across M hours"
 * line discloses the coverage so the shape doesn't read as more continuous
 * than it is.
 *
 * v1.29.x — a day navigator (`TileHeader`'s `right` slot, per ui-standards.md
 * §11) pages the same route backward through prior days; "next" is disabled
 * at today, so the view can never step into the future. A day outside the
 * dense retention window (`DENSE_INTRADAY_RETENTION_DAYS`) reads back at the
 * coarser hourly grain instead of an empty chart — `resolution` on the DTO
 * tells the caption which, and the tension read is always absent on an
 * hourly day (it needs per-sample resolution to stay honest). A failed fetch
 * renders `<QueryErrorRow>` with a retry action instead of falling through
 * to the empty-day copy.
 *
 * `initialDateKey` pins the first day shown, for callers that already know
 * which day they are talking about — the workout detail page seeds it with
 * the session's `dayKey` so the chart opens on the day of the workout. The
 * navigator still works from there, so "the day before" stays one tap away.
 * Absent, the view opens on today and keeps tracking it.
 *
 * `emptyMessage` replaces the not-enough-readings sentence. The workout page
 * passes one that says "outside workouts": a workout's own heart rate lives
 * on the workout, not in this series, so the generic sentence sat under a
 * full heart-rate curve from the same day and read as a contradiction.
 */
/**
 * The day's series for `metric`, from its route, and how a value of it is
 * labelled. HRV names the measure it drew: SDNN and RMSSD are not one number.
 */
function useIntradayDay(
  metric: IntradayChartMetric,
  dateKey: string,
  enabled: boolean,
) {
  const { t } = useTranslations();
  const view = METRIC_VIEW[metric];
  const query = useQuery({
    queryKey:
      metric === "pulse"
        ? queryKeys.insightsPulseIntraday(dateKey)
        : queryKeys.insightsVitalIntraday(metric, dateKey),
    queryFn: () =>
      apiGet<IntradayPulseDto>(
        metric === "pulse"
          ? `/api/insights/pulse/intraday?date=${dateKey}`
          : `/api/insights/intraday?kind=${metric}&date=${dateKey}`,
      ),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });
  const type = query.data?.type;
  const valueLabel =
    metric === "hrv" && type
      ? `${t(view.label)} (${type === "HRV_RMSSD" ? "RMSSD" : "SDNN"})`
      : t(view.label);
  return { ...query, view, valueLabel };
}

/**
 * Whole-number ticks on an even step, the resting line inside the scale,
 * never above a ceiling (SpO2 stays at or under 100 %). The label column is
 * as wide as the longest tick with its unit, so no label is cut.
 */
function useValueAxis(
  series: IntradayHrBucket[] | undefined,
  baseline: number | null | undefined,
  view: { unit: string; max?: number },
) {
  const axis = useMemo(
    () =>
      niceAxis([...(series ?? []).map((b) => b.mean), baseline ?? null], {
        integer: true,
        max: view.max,
      }),
    [series, baseline, view.max],
  );
  const axisWidth = useMemo(() => {
    const longest = Math.max(
      0,
      ...(axis?.ticks ?? []).map(
        (tick) => `${tick}${axisUnitSuffix(view.unit)}`.length,
      ),
    );
    return Math.max(44, Math.ceil(longest * 7.5) + 4);
  }, [axis, view.unit]);
  return { axis, axisWidth };
}

/**
 * The one line under the title: the tension or hourly note when there is
 * one, else the coverage of a day with gaps, else how the day is averaged.
 */
function captionLine(
  t: (key: string, values?: Record<string, string | number>) => string,
  data: IntradayPulseDto | undefined,
  coverage: { readingCount: number; hours: number } | null,
): { text: string; coverage: boolean } {
  if (data?.tension) {
    return {
      text: t(`insights.intradayPulse.tension.${data.tension.partOfDay}`),
      coverage: false,
    };
  }
  if (data?.resolution === "hourly") {
    return { text: t("insights.intradayPulse.hourlyNote"), coverage: false };
  }
  if (coverage) {
    return {
      text: t(
        coverage.readingCount === 1
          ? "insights.intradayPulse.coverageOne"
          : "insights.intradayPulse.coverageMany",
        { count: coverage.readingCount, hours: coverage.hours },
      ),
      coverage: true,
    };
  }
  return { text: t("insights.intradayPulse.caption"), coverage: false };
}

/** Fewest present buckets that make a course worth drawing across 24 h. */
const MIN_BUCKETS_FOR_COURSE = 3;

interface IntradayPulseChartProps {
  userTimezone?: string;
  initialDateKey?: string;
  emptyMessage?: string;
  /**
   * The readings drawn: heart rate (the default, with its resting baseline
   * and tension read), or the SpO2 and HRV readings of the day on their
   * pages, read through `/api/insights/intraday`.
   */
  metric?: IntradayChartMetric;
}

export function IntradayPulseChart({
  userTimezone,
  initialDateKey,
  emptyMessage,
  metric = "pulse",
}: IntradayPulseChartProps) {
  const { isAuthenticated } = useAuth();
  const { t } = useTranslations();
  const fmt = useFormatters();
  const tz = userTimezone ?? DEFAULT_TIMEZONE;
  const todayKey = userDayKey(new Date(), tz);
  // `null` tracks "today" live (so a session left open across midnight keeps
  // following the current day); a non-null value pins the viewed day once
  // the user has navigated away from today — or from the start, when the
  // caller seeded a day of its own.
  const [selectedDateKey, setSelectedDateKey] = useState<string | null>(
    initialDateKey ?? null,
  );
  const dateKey = selectedDateKey ?? todayKey;
  const isToday = dateKey === todayKey;

  const goToPreviousDay = () => setSelectedDateKey(shiftDateKey(dateKey, -1));
  const goToNextDay = () => {
    const next = shiftDateKey(dateKey, 1);
    // Defence in depth alongside the button's `disabled` — never step past
    // today regardless of how the handler is reached.
    if (next > todayKey) return;
    setSelectedDateKey(next === todayKey ? null : next);
  };

  const { view, valueLabel, data, isLoading, isError, error, refetch } =
    useIntradayDay(metric, dateKey, isAuthenticated);

  const bucketMinutes = data?.bucketMinutes ?? BUCKET_MINUTES;

  // A handful of spot readings scattered across the day must never read as
  // a smooth, continuous curve — that fabricates a shape the data doesn't
  // support. Building one grid point per possible bucket (present buckets
  // carry their mean, absent ones are `null`) lets `connectNulls={false}`
  // below break the area over any missing bucket instead of interpolating
  // across it, so only genuinely adjacent readings connect.
  const chartData = useMemo(() => {
    const series = data?.series;
    if (!series || series.length === 0) return [];
    const byMinute = new Map(series.map((b) => [b.startMinute, b.mean]));
    const points: Array<{ minute: number; label: string; bpm: number | null }> =
      [];
    for (let minute = 0; minute < 1440; minute += bucketMinutes) {
      points.push({
        minute,
        label: minuteLabel(minute),
        bpm: byMinute.get(minute) ?? null,
      });
    }
    return points;
  }, [data?.series, bucketMinutes]);

  const { axis, axisWidth } = useValueAxis(data?.series, data?.baseline, view);

  // The coverage disclosure only fires when the chart actually contains a
  // break — a fully contiguous day already reads honestly without it. Whole
  // hours (not fractional) keep the copy simple across locales.
  const coverage = useMemo(() => {
    const series = data?.series;
    if (!series || series.length < 2) return null;
    const sorted = [...series].sort((a, b) => a.startMinute - b.startMinute);
    let hasGap = false;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].startMinute - sorted[i - 1].startMinute > bucketMinutes) {
        hasGap = true;
        break;
      }
    }
    if (!hasGap) return null;
    const readingCount = sorted.reduce((sum, b) => sum + b.count, 0);
    const first = sorted[0].startMinute;
    const last = sorted[sorted.length - 1].startMinute + bucketMinutes;
    const hours = Math.max(1, Math.round((last - first) / 60));
    return { readingCount, hours };
  }, [data?.series, bucketMinutes]);

  const line = captionLine(t, data, coverage);

  const dayLabel = isToday
    ? t("insights.intradayPulse.today")
    : fmt.dateShortSmartCalendar(dateKey);

  return (
    <div
      data-slot={
        metric === "pulse" ? "intraday-pulse-chart" : `intraday-${metric}-chart`
      }
      // A plain card, like every other chart card and the day view it
      // opens into. The coloured identity edge it used to carry read as a
      // warning stripe beside a workout.
      className="bg-card space-y-1.5 rounded-xl border p-4 md:p-6"
    >
      <TileHeader
        // No glyph: the title needs the room beside the stepper at 390 px.
        title={t(view.title)}
        right={
          <div
            data-slot="intraday-pulse-day-nav"
            className="flex items-center gap-0.5"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11 sm:size-8"
              onClick={goToPreviousDay}
              aria-label={t("insights.intradayPulse.previousDay")}
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
            </Button>
            {/* v1.42 — the date opens the whole day this chart is one part
                of, the one thing every date in the app does. */}
            <span className="min-w-12 text-center text-xs">
              <DayLink date={dateKey} size="xs">
                {dayLabel}
              </DayLink>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="min-h-11 min-w-11 sm:size-8"
              onClick={goToNextDay}
              disabled={isToday}
              aria-label={t("insights.intradayPulse.nextDay")}
            >
              <ChevronRight className="size-4" aria-hidden="true" />
            </Button>
          </div>
        }
      />
      {/* One line under the title: the tension or hourly note when there is
          one, else the coverage of a day with gaps, else how it is averaged. */}
      <p
        data-slot={line.coverage ? "intraday-pulse-coverage" : undefined}
        className="text-muted-foreground text-xs leading-snug"
      >
        {line.text}
      </p>

      {isLoading ? (
        <Skeleton className="h-[180px] w-full rounded-lg" />
      ) : isError ? (
        <QueryErrorRow
          inset
          error={error}
          slot="intraday-pulse-error"
          onRetry={() => void refetch()}
        />
      ) : (data?.series?.length ?? 0) < MIN_BUCKETS_FOR_COURSE ? (
        // A lone reading or two on a 24-hour axis drew a dot in an empty
        // field and called it the course of the day. Below a handful of
        // buckets the card says there is not enough for a course.
        <ChartEmptyState title={emptyMessage ?? t(view.empty)} height={176} />
      ) : (
        <div className="touch-pan-y">
          <ResponsiveContainer width="100%" height={180}>
            <AreaChart data={chartData}>
              <defs>
                <linearGradient
                  id={`intraday-${metric}-fill`}
                  x1="0"
                  y1="0"
                  x2="0"
                  y2="1"
                >
                  <stop
                    offset="0%"
                    stopColor="var(--chart-1)"
                    stopOpacity={0.3}
                  />
                  <stop
                    offset="100%"
                    stopColor="var(--chart-1)"
                    stopOpacity={0}
                  />
                </linearGradient>
              </defs>
              <CartesianGrid
                strokeDasharray="3 3"
                stroke="var(--border)"
                opacity={0.5}
              />
              <XAxis
                dataKey="minute"
                type="number"
                domain={[0, 1440]}
                ticks={AXIS_TICKS}
                tickFormatter={minuteLabel}
                tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                tickLine={false}
                axisLine={false}
              />
              <YAxis
                domain={axis?.domain ?? ["auto", "auto"]}
                ticks={axis?.ticks}
                tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                tickLine={false}
                axisLine={false}
                unit={axisUnitSuffix(view.unit)}
                width={axisWidth}
              />
              <Tooltip
                content={richTooltipContent({
                  label: (minute) => minuteLabel(Number(minute)),
                  formatter: (value) => [
                    `${value}\u00a0${view.unit}`,
                    valueLabel,
                  ],
                })}
              />
              {data?.tension ? (
                <ReferenceArea
                  x1={data.tension.startMinute}
                  x2={data.tension.endMinute}
                  fill="var(--warning)"
                  fillOpacity={0.14}
                  ifOverflow="extendDomain"
                />
              ) : null}
              {data?.baseline != null ? (
                <ReferenceLine
                  y={data.baseline}
                  stroke="var(--muted-foreground)"
                  strokeDasharray="5 5"
                  strokeOpacity={0.7}
                  label={{
                    value: t("insights.intradayPulse.baseline"),
                    position: "insideTopLeft",
                    fill: "var(--muted-foreground)",
                    fontSize: 10,
                  }}
                />
              ) : null}
              {/* `connectNulls={false}` (the default, spelled out here for
                  intent) is the honesty fix: `chartData` carries one point
                  per possible bucket, `null` where no reading exists, so a
                  gap of missing buckets breaks the line/fill instead of
                  interpolating a shape across hours of silence. `dot`
                  keeps an isolated reading visible as a point even where
                  it has no neighbour to connect to. */}
              <Area
                type="monotone"
                dataKey="bpm"
                stroke="var(--chart-1)"
                strokeWidth={2}
                fill={`url(#intraday-${metric}-fill)`}
                dot={{ r: 2, fill: "var(--chart-1)", strokeWidth: 0 }}
                activeDot={{ r: 4 }}
                connectNulls={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
