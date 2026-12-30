/**
 * A comparison never changes what the chart shows of the current period.
 *
 * The prior period used to ride the main read, stretched backwards. "Last
 * year" then asked for more days than the server serves daily, so a 7- or
 * 30-day tab drew weekly means as if they were days, and the shifted Mondays
 * landed on Tuesdays and matched nothing: no overlay, over two years of data.
 *
 * Both hooks run here against a server stand-in that keeps the real contract:
 * one row per local day up to the day cap, one per week past it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { makeBucketLabelFormatters } from "@/lib/charts/bucket-label";
import { COMPARISON_SHIFT_DAYS } from "@/lib/charts/comparison-shift";
import type {
  ChartRangePoints,
  ComparisonBaseline,
} from "@/lib/dashboard/chart-overlay-prefs";
import { BUCKET_CAP } from "@/lib/measurements/range-aggregation";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey, weekdayOfDateKey } from "@/lib/tz/format";
import { startOfLocalDayKey } from "@/lib/tz/local-day";

import { makeDayKeyFormatter } from "../health-chart/series-math";
import { useHealthChartSeries } from "../health-chart/use-health-chart-series";
import { useHealthChartView } from "../health-chart/use-health-chart-view";

const NOW = new Date("2026-11-18T10:00:00.000Z");
const DAY = 86_400_000;
const HISTORY_DAYS = 760;
const ZONES = ["Europe/Berlin", "America/Los_Angeles", "Pacific/Auckland"];

/** A value that climbs one per day, so a value names its day. */
const valueOf = (day: string) =>
  Math.round(dayKeyAsUtcMidnight(day).getTime() / DAY);

/** Settled reads by query key; a miss is fetched between two renders. */
const settled = new Map<string, unknown>();
const FAILED = Symbol("failed");
let pending: Array<Promise<void>> = [];

vi.mock("@tanstack/react-query", () => ({
  keepPreviousData: (previous: unknown) => previous,
  useQuery: (options: {
    queryKey: readonly unknown[];
    queryFn: () => Promise<unknown>;
    select?: (data: unknown) => unknown;
    enabled?: boolean;
  }) => {
    if (options.enabled === false) return { data: undefined };
    const key = JSON.stringify(options.queryKey);
    if (!settled.has(key)) {
      pending.push(
        options.queryFn().then(
          (data) => void settled.set(key, data),
          () => void settled.set(key, FAILED),
        ),
      );
      return { data: undefined, isLoading: true };
    }
    const data = settled.get(key);
    if (data === FAILED) return { data: undefined, isLoading: false };
    return {
      data: options.select ? options.select(data) : data,
      isLoading: false,
    };
  },
}));

let zone = ZONES[0];
/** The length in days of every daily read the chart asked for. */
let windows: number[] = [];

function serve(url: URL) {
  const today = userDayKey(NOW, zone);
  if (url.pathname === "/api/measurements/series") {
    const days = Number(url.searchParams.get("days"));
    return {
      points: Array.from({ length: Math.min(days, HISTORY_DAYS) }, (_, i) => {
        const night = shiftDateKey(today, -i);
        return {
          at: startOfLocalDayKey(night, zone).toISOString(),
          value: valueOf(night),
        };
      }),
    };
  }
  const from = Date.parse(url.searchParams.get("from")!);
  const to = Date.parse(url.searchParams.get("to")!);
  const span = Math.ceil((to - from) / DAY);
  windows.push(span);
  const weeks = new Map<string, number[]>();
  for (let i = HISTORY_DAYS - 1; i >= 0; i -= 1) {
    const day = shiftDateKey(today, -i);
    const at = startOfLocalDayKey(day, zone).getTime() + 8 * 3_600_000;
    if (at < from || at > to) continue;
    const key =
      span > BUCKET_CAP.daily
        ? shiftDateKey(day, -((weekdayOfDateKey(day) + 6) % 7))
        : day;
    weeks.set(key, [...(weeks.get(key) ?? []), valueOf(day)]);
  }
  return {
    measurements: [...weeks].map(([day, values]) => ({
      measuredAt: startOfLocalDayKey(day, zone).toISOString(),
      value: values.reduce((a, b) => a + b, 0) / values.length,
      count: values.length,
    })),
  };
}

const tzFmt = makeBucketLabelFormatters("en", "AUTO");

async function chart(
  type: string,
  rangePoints: ChartRangePoints,
  baseline: ComparisonBaseline,
) {
  const types = [type];
  let out:
    | (ReturnType<typeof useHealthChartView> & { priorPending: boolean })
    | undefined;
  function Probe() {
    const { chartQuery, priorData, priorPending } = useHealthChartSeries({
      types,
      valueMode: "raw",
      bmiDivisor: null,
      valueScale: 1,
      valueOffset: 0,
      userTimezone: zone,
      dayKeyFormatter: makeDayKeyFormatter(zone),
      tzFmt,
      rangePoints,
      effectiveCompareBaseline: baseline,
      enabled: true,
    });
    const view = useHealthChartView({
      data: chartQuery.data,
      priorData,
      rangePoints,
      types,
      userTimezone: zone,
      tzFmt,
      showMA: false,
      showTrend: false,
      showBands: false,
      effectiveCompareBaseline: baseline,
      mini: false,
      isLoading: chartQuery.isLoading,
      isError: false,
    });
    out = { ...view, priorPending };
    return null;
  }
  renderToStaticMarkup(<Probe />);
  await Promise.all(pending);
  pending = [];
  renderToStaticMarkup(<Probe />);
  return out!;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  settled.clear();
  windows = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) =>
      Response.json({
        data: serve(new URL(String(input), "http://localhost")),
        error: null,
      }),
    ),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe.each(ZONES)("the comparison overlay in %s", (timeZone) => {
  beforeEach(() => {
    zone = timeZone;
  });

  const cases = (["WEIGHT", "SLEEP_DURATION"] as const).flatMap((type) =>
    ([7, 30, 90] as const).flatMap((range) =>
      (["lastMonth", "lastYear"] as const).map(
        (baseline) => [type, range, baseline] as const,
      ),
    ),
  );

  it.each(cases)(
    "%s on the %i-day tab: the same points as without %s, each beside its own earlier day",
    async (type, range, baseline) => {
      const plain = await chart(type, range, "none");
      const compared = await chart(type, range, baseline);

      expect(compared.chartData).toEqual(plain.chartData);
      expect(compared.visibleStatsByType).toEqual(plain.visibleStatsByType);
      expect(compared.hasComparisonData).toBe(true);
      const points = compared.chartDataWithCompare!;
      expect(points.length).toBeGreaterThan(range === 90 ? 12 : range - 2);
      for (const point of points) {
        // A day a year ago is that day's value; a week, the shifted week's.
        expect(point[`${type}_compare`]).toBeCloseTo(
          (point[type] as number) - COMPARISON_SHIFT_DAYS[baseline],
          6,
        );
      }
      // A tab drawn from days never asks past what is served daily.
      expect(Math.max(0, ...windows)).toBeLessThanOrEqual(BUCKET_CAP.daily);
    },
  );

  it("folds each Monday to Sunday into its own week on the 90-day tab", async () => {
    const { chartData } = await chart("WEIGHT", 90, "none");
    // Every full week averages to its Thursday.
    for (const point of chartData!.slice(1, -1)) {
      expect(point.WEIGHT).toBe(point.timestamp / DAY + 3);
      expect(new Date(point.timestamp).getUTCDay()).toBe(1);
    }
  });

  it("says so when the earlier period could not be read", async () => {
    const answer = vi.mocked(fetch).getMockImplementation()!;
    const end = shiftDateKey(userDayKey(NOW, zone), -300);
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = new URL(String(input), "http://localhost");
      return url.searchParams.get("to")! < end
        ? new Response(null, { status: 500 })
        : answer(input, init);
    });
    const compared = await chart("WEIGHT", 30, "lastYear");
    expect(compared.chartData?.length).toBeGreaterThan(28);
    expect(compared.hasComparisonData).toBe(false);
    expect(compared.priorPending).toBe(false);
  });

  it("compares the All tab from its own series", async () => {
    const { chartDataWithCompare } = await chart("WEIGHT", 0, "lastYear");
    expect(windows).toHaveLength(1);
    const byMonth = new Map(
      chartDataWithCompare!.map((point) => [point.timestamp, point]),
    );
    const compared = chartDataWithCompare!.filter(
      (point) => point.WEIGHT_compare !== undefined,
    );
    expect(compared.length).toBeGreaterThan(12);
    for (const point of compared) {
      const at = new Date(point.timestamp);
      const yearBefore = byMonth.get(
        Date.UTC(at.getUTCFullYear() - 1, at.getUTCMonth(), 1),
      );
      expect(point.WEIGHT_compare).toBe(yearBefore?.WEIGHT);
    }
  });
});
