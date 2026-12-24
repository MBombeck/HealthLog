"use client";

import type { ComponentProps, ReactNode } from "react";
import dynamic from "next/dynamic";

import { ChartErrorBoundary } from "@/components/charts/chart-error-state";
import {
  ChartSkeleton,
  MoodChartSkeleton,
} from "@/components/charts/chart-skeleton";
import { HealthChartDynamic } from "@/components/charts/health-chart-dynamic";
import { RecentWorkoutsTile } from "@/components/dashboard/recent-workouts-tile";
import { RecentAchievementsCard } from "@/components/gamification/recent-achievements-card";
import { VorsorgeDashboardCard } from "@/components/measurement-reminders/vorsorge-dashboard-card";
import { BATCH_COVERAGE_DAYS } from "@/lib/dashboard/batch-chart-types";
import { MEASUREMENT_TYPE_LABEL_KEYS } from "@/lib/measurements/type-label-keys";
import { importWithRetry } from "@/lib/retry-import";

import type { ChartCapableWidgetId } from "@/components/dashboard/dashboard-gates";
import type { DashboardTileContext } from "./tile-context";
import type { BatchedSeriesRow } from "./use-dashboard-data";
import { pulseTileMeasure } from "@/lib/dashboard/pulse-tile";

// The loaders retry a rejected chunk import once (a lazy import caches its
// rejection for good, so a transient 404 from a stale shell would brick the
// card for the session), and each mount sits in a `<ChartErrorBoundary>` so a
// chunk that still fails degrades to one error card instead of the route's
// `error.tsx`.
const MoodChartLazy = dynamic(
  () =>
    importWithRetry(() => import("@/components/charts/chart-runtime")).then(
      (mod) => ({ default: mod.MoodChart }),
    ),
  { ssr: false, loading: () => <MoodChartSkeleton /> },
);
const MoodChart = (props: ComponentProps<typeof MoodChartLazy>) => (
  <ChartErrorBoundary>
    <MoodChartLazy {...props} />
  </ChartErrorBoundary>
);
const MedicationComplianceChartLazy = dynamic(
  () =>
    importWithRetry(() => import("@/components/charts/chart-runtime")).then(
      (mod) => ({ default: mod.MedicationComplianceChart }),
    ),
  { ssr: false, loading: () => <ChartSkeleton /> },
);
const MedicationComplianceChart = (
  props: ComponentProps<typeof MedicationComplianceChartLazy>,
) => (
  <ChartErrorBoundary>
    <MedicationComplianceChartLazy {...props} />
  </ChartErrorBoundary>
);

// Warm the shared `chart-runtime` chunk during hydration. The charts mount
// through `ssr: false` dynamics, which start their import only at mount;
// firing it at module evaluation lets the download overlap hydration. The
// dynamics resolve through the same `importWithRetry` promise.
if (typeof window !== "undefined") {
  void importWithRetry(() => import("@/components/charts/chart-runtime"));
}

/** What a chart card needs beyond the tile context. */
export interface ChartTileContext extends DashboardTileContext {
  preloadedSeries: Record<string, BatchedSeriesRow[]> | undefined;
  markChartReady: (id: string) => void;
}

/** One card in the chart row, positioned by `order`. */
export interface ChartEntry {
  id: string;
  order: number;
  node: ReactNode;
  /**
   * Total raw readings for the metric. Under five, a "first trend after 5
   * readings" hint sits under the chart; undefined disables the hint.
   */
  count?: number;
  /**
   * The cell holds its skeleton until every gated chart's data settled (or
   * the reveal timeout fired). Data-backed charts set this; the cards that
   * skeleton themselves do not.
   */
  revealGated?: boolean;
}

/**
 * A chart-row card: the layout widget that switches and orders it, the card's
 * own rule (a data floor, a module, a resolved layout), and the card itself.
 * Unlike the strip, the chart row reads the widget's chart flag (`visible`),
 * which `buildChartEntries` applies for every card.
 */
interface ChartTile {
  id: string;
  /** Typed against the one capability list Settings also reads. */
  widget: ChartCapableWidgetId;
  orderOffset?: number;
  revealGated?: boolean;
  /**
   * The card's data floor: false when it has nothing to show, so an empty
   * card never renders (`src/lib/data/shown.ts`). Every card has one.
   */
  visible: (ctx: DashboardTileContext) => boolean;
  count?: (ctx: DashboardTileContext) => number;
  /**
   * A card about the app rather than the record (the unlocks, which a first
   * sign-in already earns): it rides along with data and never stands for
   * it, so a record with nothing else still gets the page's empty state.
   */
  companion?: true;
  render: (ctx: ChartTileContext) => ReactNode;
}

const countOf = (summary: { count?: number } | null | undefined) =>
  summary?.count ?? 0;

const BMI_BANDS = [
  { min: 0, max: 17, color: "var(--destructive)", opacity: 0.16 },
  { min: 17, max: 18.5, color: "var(--warning)", opacity: 0.18 },
  { min: 18.5, max: 24.9, color: "var(--success)", opacity: 0.2 },
  { min: 24.9, max: 29.9, color: "var(--warning)", opacity: 0.18 },
  { min: 29.9, max: 120, color: "var(--destructive)", opacity: 0.16 },
];

const hasRestingHr = (ctx: DashboardTileContext) =>
  pulseTileMeasure(countOf(ctx.summaries?.RESTING_HEART_RATE)) ===
  "RESTING_HEART_RATE";

/**
 * A measurement chart card with the props every dashboard chart shares: its
 * reveal report, the comparison baseline, day doors and, unless the card
 * says otherwise, the batched series slice and the profile time zone.
 */
function metricChart(
  ctx: ChartTileContext,
  id: string,
  props: Omit<
    ComponentProps<typeof HealthChartDynamic>,
    "onDataReady" | "compareBaseline" | "dayLinks"
  >,
  { batched = true, timezone = true } = {},
): ReactNode {
  return (
    <HealthChartDynamic
      key={id}
      onDataReady={() => ctx.markChartReady(id)}
      {...(batched
        ? {
            preloadedSeries: ctx.preloadedSeries,
            preloadedCoverageDays: BATCH_COVERAGE_DAYS,
          }
        : {})}
      compareBaseline={ctx.compareBaseline}
      {...(timezone ? { userTimezone: ctx.user?.timezone } : {})}
      dayLinks
      {...props}
    />
  );
}

/** Every chart-row card, in the order the cards are collected. */
export const CHART_TILES: readonly ChartTile[] = [
  {
    id: "weight-chart",
    widget: "weight",
    revealGated: true,
    visible: (ctx) => countOf(ctx.summaries?.WEIGHT) > 0,
    count: (ctx) => ctx.summaries?.WEIGHT?.count ?? 0,
    render: (ctx) =>
      metricChart(ctx, "weight-chart", {
        chartKey: "weight",
        types: ["WEIGHT"],
        title: ctx.t("dashboard.weight"),
        unit: ctx.unitDisplay.unitFor("WEIGHT"),
        valueBands: ctx.weightDisplayBands,
        valueScale: ctx.unitDisplay.transformFor("WEIGHT").factor,
      }),
  },
  {
    // BMI rides the weight widget, right behind its chart, and only for a
    // profile that carries a height.
    id: "bmi-chart",
    widget: "weight",
    orderOffset: 0.5,
    revealGated: true,
    visible: (ctx) =>
      countOf(ctx.summaries?.WEIGHT) > 0 && Boolean(ctx.user?.heightCm),
    render: (ctx) =>
      metricChart(
        ctx,
        "bmi-chart",
        {
          chartKey: "bmi",
          types: ["WEIGHT"],
          title: ctx.t("targets.bmi"),
          unit: "kg/m²",
          valueMode: "bmi",
          valueBands: BMI_BANDS,
        },
        { timezone: false },
      ),
  },
  {
    id: "bp-chart",
    widget: "bp",
    revealGated: true,
    visible: (ctx) =>
      countOf(ctx.summaries?.BLOOD_PRESSURE_SYS) > 0 ||
      countOf(ctx.summaries?.BLOOD_PRESSURE_DIA) > 0,
    count: (ctx) =>
      Math.max(
        ctx.summaries?.BLOOD_PRESSURE_SYS?.count ?? 0,
        ctx.summaries?.BLOOD_PRESSURE_DIA?.count ?? 0,
      ),
    render: (ctx) =>
      metricChart(ctx, "bp-chart", {
        chartKey: "bp",
        types: ["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"],
        title: ctx.t("dashboard.bloodPressure"),
        unit: "mmHg",
        targetZones: ctx.bpTargetZones,
      }),
  },
  {
    // The resting series against the resting band when there is one;
    // otherwise raw heart rate WITHOUT the band, which would mark expected
    // workout heart rate as outside target.
    id: "pulse-chart",
    widget: "pulse",
    revealGated: true,
    visible: (ctx) =>
      countOf(ctx.summaries?.PULSE) > 0 ||
      countOf(ctx.summaries?.RESTING_HEART_RATE) > 0,
    count: (ctx) => ctx.summaries?.PULSE?.count ?? 0,
    render: (ctx) =>
      metricChart(ctx, "pulse-chart", {
        chartKey: "pulse",
        types: [pulseTileMeasure(countOf(ctx.summaries?.RESTING_HEART_RATE))],
        title: hasRestingHr(ctx)
          ? ctx.t(MEASUREMENT_TYPE_LABEL_KEYS.RESTING_HEART_RATE)
          : ctx.t("dashboard.pulse"),
        unit: "bpm",
        valueBands: hasRestingHr(ctx) ? ctx.pulseBands : undefined,
      }),
  },
  {
    id: "bodyFat-chart",
    widget: "bodyFat",
    revealGated: true,
    visible: (ctx) => countOf(ctx.summaries?.BODY_FAT) > 0,
    count: (ctx) => ctx.summaries?.BODY_FAT?.count ?? 0,
    render: (ctx) =>
      metricChart(ctx, "bodyFat-chart", {
        chartKey: "bodyFat",
        types: ["BODY_FAT"],
        title: ctx.t("dashboard.bodyFat"),
        unit: "%",
        valueBands: ctx.bodyFatBands,
      }),
  },
  {
    id: "mood-chart",
    widget: "mood",
    revealGated: true,
    visible: (ctx) => countOf(ctx.moodSummary) > 0,
    count: (ctx) => ctx.moodSummary?.count ?? 0,
    render: (ctx) => (
      <MoodChart
        key="mood-chart"
        onDataReady={() => ctx.markChartReady("mood-chart")}
        compareBaseline={ctx.compareBaseline}
        chartKey="mood"
        dayLinks
      />
    ),
  },
  {
    // Sleep is never batched: it reads its own per-night series.
    id: "sleep-chart",
    widget: "sleep",
    revealGated: true,
    visible: (ctx) => countOf(ctx.summaries?.SLEEP_DURATION) > 0,
    count: (ctx) => ctx.summaries?.SLEEP_DURATION?.count ?? 0,
    render: (ctx) =>
      metricChart(
        ctx,
        "sleep-chart",
        {
          chartKey: "sleep",
          types: ["SLEEP_DURATION"],
          title: ctx.t("dashboard.sleep") ?? "Sleep",
          unit: "h",
        },
        { batched: false },
      ),
  },
  {
    id: "steps-chart",
    widget: "steps",
    revealGated: true,
    visible: (ctx) => countOf(ctx.summaries?.ACTIVITY_STEPS) > 0,
    count: (ctx) => ctx.summaries?.ACTIVITY_STEPS?.count ?? 0,
    render: (ctx) =>
      metricChart(ctx, "steps-chart", {
        chartKey: "steps",
        types: ["ACTIVITY_STEPS"],
        title: ctx.t("dashboard.steps") ?? "Steps",
      }),
  },
  {
    // Adherence over `/api/medications/intake?scope=compliance&days=N`.
    id: "medications",
    widget: "medications",
    revealGated: true,
    visible: (ctx) => ctx.dataFloors.medications,
    render: (ctx) => (
      <MedicationComplianceChart
        key="medications"
        onDataReady={() => ctx.markChartReady("medications")}
        compareBaseline={ctx.compareBaseline}
        userTimezone={ctx.user?.timezone}
        dayLinks
      />
    ),
  },
  {
    // The preventive-care summary: shown with a checkup due or a visit
    // planned; fetches its own list and skeletons itself, so it stays out of
    // the reveal gate.
    id: "vorsorge",
    widget: "vorsorge",
    visible: (ctx) => ctx.dataFloors.preventiveCare,
    render: () => <VorsorgeDashboardCard key="vorsorge" />,
  },
  {
    // Shown once something is unlocked. It waits for the real layout: on the
    // fallback layout it would flash in and retract for a person who
    // switched it off.
    id: "achievements",
    widget: "achievements",
    companion: true,
    visible: (ctx) => ctx.layoutResolved && ctx.dataFloors.achievements,
    render: () => <RecentAchievementsCard key="achievements" />,
  },
  {
    // Same layout wait as the achievements card, and only with a workout.
    id: "recentWorkouts",
    widget: "recentWorkouts",
    visible: (ctx) =>
      ctx.layoutResolved &&
      ctx.user?.modules?.workouts !== false &&
      ctx.dataFloors.workouts,
    render: () => <RecentWorkoutsTile key="recentWorkouts" />,
  },
];

/**
 * The chart-row cards whose widget chart flag is on and whose rule passes.
 * Companion cards only appear beside a data card or a strip tile.
 */
export function visibleChartTiles(
  ctx: DashboardTileContext,
  stripCount = 0,
): readonly ChartTile[] {
  const tiles = CHART_TILES.filter(
    (tile) => ctx.isChartVisible(tile.widget) && tile.visible(ctx),
  );
  const hasData = stripCount > 0 || tiles.some((tile) => !tile.companion);
  return hasData ? tiles : [];
}

/** The ids the shared chart reveal waits for, in card order. */
export function revealChartIds(tiles: readonly ChartTile[]): string[] {
  return tiles.filter((tile) => tile.revealGated).map((tile) => tile.id);
}

/** The chart row for this render, sorted by layout order. */
export function buildChartEntries(
  tiles: readonly ChartTile[],
  ctx: ChartTileContext,
): ChartEntry[] {
  const entries: ChartEntry[] = tiles.map((tile) => ({
    id: tile.id,
    order: ctx.widgetOrder(tile.widget) + (tile.orderOffset ?? 0),
    ...(tile.count ? { count: tile.count(ctx) } : {}),
    ...(tile.revealGated ? { revealGated: true } : {}),
    node: tile.render(ctx),
  }));
  entries.sort((a, b) => a.order - b.order);
  return entries;
}
