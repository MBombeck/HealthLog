/**
 * v1.18.6 — dashboard first-paint / skeleton-reservation gates.
 *
 * Extracted verbatim from `src/app/page.tsx` so the page component reads
 * as a thinner orchestrator and these pure helpers (already unit-tested)
 * live in one cohesive module. `page.tsx` re-exports them so the existing
 * `../page` test imports stay valid.
 */
import type { DataSummary } from "@/lib/analytics/trends";
import {
  GLUCOSE_CONTEXT_BUCKETS,
  type GlucoseContextBucket,
} from "@/lib/glucose";
import type {
  DashboardLayout,
  DashboardWidgetId,
} from "@/lib/dashboard-layout";
import {
  isTileChoiceDeliberate,
  MAX_DEFAULT_TILES,
} from "@/lib/dashboard/default-tiles";
import { TILE_CAPABLE_WIDGET_IDS } from "@/lib/dashboard/tile-widgets";
import {
  HRV_MEASURE_LABEL_KEY,
  primaryHrvMeasure,
  type HrvMeasure,
} from "@/lib/measurements/hrv-measure";

/**
 * v1.7.0 — first-paint gate for the dashboard tile strip.
 *
 * `primaryLoading` comes from the snapshot cell that drives the tiles. A
 * disabled TanStack query reports `isLoading: false` (idle fetch status),
 * so keying off another source flashes the empty state for the whole
 * fetch. Pure + exported so the gate has direct unit coverage without
 * mounting the page.
 */
export function resolveDashboardFirstPaintGate(input: {
  trendCardCount: number;
  chartCount: number;
  configuredTileCount: number;
  primaryLoading: boolean;
}): { showTileStripSkeleton: boolean; showEmptyState: boolean } {
  const showTileStripSkeleton =
    input.trendCardCount === 0 &&
    input.primaryLoading &&
    input.configuredTileCount > 0;
  const showEmptyState =
    input.trendCardCount === 0 &&
    input.chartCount === 0 &&
    !showTileStripSkeleton &&
    !input.primaryLoading;
  return { showTileStripSkeleton, showEmptyState };
}

const TILE_CAPABLE_WIDGET_ID_SET: ReadonlySet<string> = new Set(
  TILE_CAPABLE_WIDGET_IDS,
);

/**
 * v1.16.8 — silhouette count for the tile-strip skeleton: one card per
 * tile-capable, tile-visible widget (blood pressure is one tile, systolic
 * over diastolic, since 1.50); `glucose` can fan
 * out to one tile per logged context, but the contexts are unknown
 * until the snapshot lands, so it reserves one card (the sane floor).
 * Pure + exported for direct unit coverage.
 */
export function resolveConfiguredTileCount(layout: DashboardLayout): number {
  const count = layout.widgets.filter(
    (widget) =>
      TILE_CAPABLE_WIDGET_ID_SET.has(widget.id) &&
      (widget.tileVisible ?? widget.visible),
  ).length;
  // An account on the default set shows at most six tiles.
  return isTileChoiceDeliberate(layout)
    ? count
    : Math.min(count, MAX_DEFAULT_TILES);
}

/**
 * Widget ids with a chart-row card on the web dashboard: exactly the
 * `widget` of every `CHART_TILES` entry in `tiles/chart-tiles.tsx`
 * (`chart-capable-widget-ids-guard.test.ts` pins the equality). The chart
 * flag (`visible`) of any other widget is read by nothing, so Settings
 * offers the chart switch only for these ids and the dashboard reads the
 * same list; the native client never draws a chart from the flag.
 */
export const CHART_CAPABLE_WIDGET_IDS = [
  "weight",
  "bp",
  "pulse",
  "bodyFat",
  "mood",
  "sleep",
  "steps",
  "medications",
  "vorsorge",
  "achievements",
  "recentWorkouts",
] as const satisfies readonly DashboardWidgetId[];

export type ChartCapableWidgetId = (typeof CHART_CAPABLE_WIDGET_IDS)[number];

const CHART_CAPABLE_WIDGET_ID_SET: ReadonlySet<string> = new Set(
  CHART_CAPABLE_WIDGET_IDS,
);

/** Whether the widget has a chart-row card, so its chart switch does something. */
export function isChartCapableWidget(id: string): boolean {
  return CHART_CAPABLE_WIDGET_ID_SET.has(id);
}

/**
 * Chart-row cards left out of the loading reservation: they skeleton
 * themselves, carry no chart-shaped footprint, and gate on
 * `layoutResolved`.
 */
const SELF_RESERVING_CHART_WIDGET_IDS: ReadonlySet<string> = new Set([
  "achievements",
  "recentWorkouts",
]);

/**
 * v1.16.8 — expected chart-row card count while the snapshot is still
 * in flight. Every chart gate below needs `count > 0` from snapshot
 * data, so the cold page used to render NO chart row at all and then
 * grow ~1000 px when the snapshot landed. The best available signal
 * before data arrives is the layout config (the user's saved layout
 * when cached, the default otherwise): one card per chart-visible
 * widget, plus the BMI card that rides the weight gate when the
 * profile carries a height. Pure + exported for direct unit coverage.
 */
export function resolveChartRowPlaceholderCount(
  layout: DashboardLayout,
  opts?: { hasHeightCm?: boolean },
): number {
  let count = 0;
  for (const widget of layout.widgets) {
    if (!isChartCapableWidget(widget.id)) continue;
    if (SELF_RESERVING_CHART_WIDGET_IDS.has(widget.id)) continue;
    if (!widget.visible) continue;
    count += 1;
    if (widget.id === "weight" && opts?.hasHeightCm) count += 1;
  }
  return count;
}

/** The two measurement types the HRV surface reads (see `hrv-measure.ts`). */
export type HrvSummaryType = HrvMeasure;

/**
 * The i18n key naming each HRV series. One key per series, never a base
 * label with the measure concatenated on: the tile label paints truncated,
 * uppercase and on a single line, so an appended marker is the first thing
 * dropped in the longer locales — and the marker is the part a reader needs
 * to tell a 40 ms RMSSD night from a collapsed SDNN one.
 */
export const HRV_LABEL_KEY: Readonly<Record<HrvSummaryType, string>> =
  HRV_MEASURE_LABEL_KEY;

/**
 * Which HRV series backs the dashboard tile: the one HRV rule
 * (`primaryHrvMeasure`), RMSSD whenever the account has any, SDNN only
 * without. Deliberately not a merge — SDNN and RMSSD share `ms` but measure
 * different things, so blending them would invent a number no device
 * reported. That is why the caller is handed the winning `type` back: the
 * freshness caption has to read the series being shown, and the label names
 * the measure.
 *
 * Module gating belongs upstream and must NOT be repeated here. `HRV_RMSSD`
 * is a `recovery`-owned type, so `SUMMARY_TYPE_MODULE` carries it and
 * `gateSummariesByModules()` strips it out of `tiles.summaries` before the
 * client sees anything: a `recovery`-off account reads its SDNN here.
 */
export function pickHrvSummary(
  summaries: Record<string, DataSummary> | undefined,
): { summary: DataSummary | null; type: HrvSummaryType; labelKey: string } {
  const measure = primaryHrvMeasure(
    (type) => (summaries?.[type]?.count ?? 0) > 0,
  );
  // Neither has rows: the tile is hidden either way. Report SDNN so an
  // account with no HRV at all does not read as a ring user.
  const type = measure ?? "HEART_RATE_VARIABILITY";
  return {
    summary: summaries?.[type] ?? null,
    type,
    labelKey: HRV_LABEL_KEY[type],
  };
}

/**
 * The i18n key naming each glucose bucket on the tile strip. The untagged
 * bucket is named, not blank: a strip of cards where one carries no label
 * reads as a rendering fault, and the user needs to know the readings behind
 * it are the ones their meter never tagged.
 */
export const GLUCOSE_TILE_LABEL_KEY: Record<GlucoseContextBucket, string> = {
  FASTING: "targets.glucoseFasting",
  POSTPRANDIAL: "targets.glucosePostprandial",
  RANDOM: "targets.glucoseRandom",
  BEDTIME: "targets.glucoseBedtime",
  UNSPECIFIED: "targets.glucoseUnspecified",
};

/** One resolved glucose strip tile. */
export interface GlucoseTile {
  bucket: GlucoseContextBucket;
  labelKey: string;
  summary: DataSummary;
}

/**
 * Which glucose tiles the strip paints, in the canonical bucket order. An
 * empty result means the tile is not eligible and the whole glucose block is
 * omitted.
 *
 * #943 — the untagged bucket is in the loop, not outside it. Gating on the
 * four named contexts alone hid the tile from every account whose source
 * writes no meal-time tag, with no warning anywhere: the module was on, the
 * layout toggle was on, the readings were current, and the strip was empty.
 */
export function resolveGlucoseTiles(
  byContext: Record<string, DataSummary> | undefined,
): GlucoseTile[] {
  const tiles: GlucoseTile[] = [];
  for (const bucket of GLUCOSE_CONTEXT_BUCKETS) {
    const summary = byContext?.[bucket];
    if (!summary || summary.count <= 0) continue;
    tiles.push({ bucket, labelKey: GLUCOSE_TILE_LABEL_KEY[bucket], summary });
  }
  return tiles;
}
