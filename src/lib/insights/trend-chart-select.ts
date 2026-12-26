import type { DailyBriefing, DailyBriefingKeyFinding } from "@/lib/ai/schema";
import { isSurfaceVisible, type SurfaceModuleMap } from "@/lib/modules/surface";
import {
  localDayKeyFor,
  openEndedFetchWindow,
} from "@/lib/charts/fetch-window";
import {
  HRV_MEASURE_LABEL_KEY,
  type HrvMeasure,
} from "@/lib/measurements/hrv-measure";

/**
 * v1.8.5 — derive the Insights overview "Trends" chart set from the
 * daily briefing.
 *
 * The Trends row used to be a fixed BP / weight / mood triple. The
 * briefing already surfaces the day's load-bearing findings (each one
 * tied to a `sourceMetric`), so the row should chart exactly those
 * flagged metrics — in the briefing's own priority order, deduped,
 * capped, with the legacy triple as the fallback when the briefing is
 * empty or unavailable.
 *
 * This module is the pure mapping layer:
 *   - `TREND_CHART_CONFIG` maps every briefing `sourceMetric` to a
 *     concrete chart descriptor (which measurement series to plot, its
 *     colour + unit + i18n title key, and whether the advisor supplies
 *     a one-sentence annotation for it).
 *   - `selectTrendCharts(briefing, opts)` walks the briefing findings,
 *     resolves each to a chart slot, dedupes, caps, and falls back to
 *     the default triple when nothing usable surfaces.
 *
 * Kept free of React/Recharts so the selection logic is unit-testable
 * in isolation and the renderer stays a thin consumer.
 */

/**
 * The annotation key the advisor populates for a slot, when one exists.
 * Only the legacy triple (bp / weight / mood) carries AI annotations in
 * `trendAnnotations`; every additive metric renders chart-only.
 */
export type TrendAnnotationKey = "bp" | "weight" | "mood";

/**
 * How the slot's chart is rendered. `mood` resolves to the bespoke
 * `<MoodChart>` (self-fetching, no measurement-type series); every
 * other slot resolves to `<HealthChart>` driven by `types`.
 */
export type TrendChartKind = "health-chart" | "mood";

export interface TrendChartConfig {
  /** Stable slot id — used as the `data-metric` attribute + React key. */
  metric: string;
  /** Which chart component to mount. */
  kind: TrendChartKind;
  /**
   * Measurement series for the `health-chart` kind. Empty for `mood`
   * (the mood chart self-fetches its own aggregate).
   */
  types: string[];
  /**
   * Display unit (chart legend / tooltip) for a metric no preference
   * changes. A single-series slot whose type has a display transform
   * (weight, distance, body temperature) carries none: the renderer takes
   * the unit, scale and offset from the reader's preference instead.
   */
  unit?: string;
  /** Y-axis unit label when it differs from the value unit. */
  yAxisUnit?: string;
  /** i18n key for the chart title (`charts.*`). */
  titleKey: string;
  /**
   * i18n key for the slot's standard one-line description
   * (`insights.trendsRow.caption.*`). Every slot carries one so a card
   * never paints caption-less. For the legacy triple it is the
   * fallback the renderer shows when the advisor supplies no
   * annotation; for additive metrics it is the only caption (those
   * slots carry no advisor annotation).
   */
  captionKey: string;
  /**
   * When set, the slot carries an advisor annotation under the chart
   * and uses the typed `<TrendAnnotation>` empty-state copy. Omitted
   * for additive metrics, which fall back to {@link captionKey}.
   */
  annotationKey?: TrendAnnotationKey;
  /**
   * Routed detail page for the metric (`/insights/<slug>`), when one exists.
   * The Trends-row card links to it so the overview can drill into the metric
   * — notably the one cross-link to `/insights/steps`, which the overview
   * otherwise never offered despite the steps page existing and being used.
   * Omitted for slots with no dedicated page (mood routes through its own
   * surface; metabolic re-frames live on their composite pages).
   */
  detailHref?: string;
}

/**
 * Per-`sourceMetric` chart descriptor. `null` marks a metric that has
 * no standalone trend chart in this row (compliance + the GLP-1
 * plateau finding are adherence-context observations, not a single
 * plottable series), so a finding on that metric is skipped during
 * selection and the next finding fills the slot instead.
 *
 * Units mirror the dedicated sub-pages. A slot carries no colour: the chart
 * takes it from the measurement type, so a metric looks identical whether
 * the user lands on it here or on `/insights/<slug>`.
 */
export const TREND_CHART_CONFIG: Record<
  DailyBriefingKeyFinding["sourceMetric"],
  TrendChartConfig | null
> = {
  bp: {
    metric: "bp",
    kind: "health-chart",
    types: ["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"],
    unit: "mmHg",
    yAxisUnit: "mmHg",
    titleKey: "charts.bloodPressure",
    captionKey: "insights.trendsRow.caption.bp",
    annotationKey: "bp",
    detailHref: "/insights/blood-pressure",
  },
  weight: {
    metric: "weight",
    kind: "health-chart",
    types: ["WEIGHT"],
    titleKey: "charts.weight",
    captionKey: "insights.trendsRow.caption.weight",
    annotationKey: "weight",
    detailHref: "/insights/weight",
  },
  pulse: {
    metric: "pulse",
    kind: "health-chart",
    types: ["PULSE"],
    unit: "bpm",
    yAxisUnit: "bpm",
    titleKey: "charts.pulse",
    captionKey: "insights.trendsRow.caption.pulse",
    detailHref: "/insights/pulse",
  },
  mood: {
    metric: "mood",
    kind: "mood",
    types: [],
    titleKey: "charts.mood",
    captionKey: "insights.trendsRow.caption.mood",
    annotationKey: "mood",
    detailHref: "/insights/mood",
  },
  sleep: {
    metric: "sleep",
    kind: "health-chart",
    types: ["SLEEP_DURATION"],
    unit: "h",
    yAxisUnit: "h",
    titleKey: "charts.sleep",
    captionKey: "insights.trendsRow.caption.sleep",
    detailHref: "/insights/sleep",
  },
  steps: {
    metric: "steps",
    kind: "health-chart",
    types: ["ACTIVITY_STEPS"],
    unit: "steps",
    yAxisUnit: "steps",
    titleKey: "charts.steps",
    captionKey: "insights.trendsRow.caption.steps",
    detailHref: "/insights/steps",
  },
  hrv: {
    metric: "hrv",
    kind: "health-chart",
    // SDNN as written; a row with presence charts the account's HRV measure
    // instead (`withHrvMeasure`), never the two as one line.
    types: ["HEART_RATE_VARIABILITY"],
    unit: "ms",
    yAxisUnit: "ms",
    titleKey: "charts.hrv",
    captionKey: "insights.trendsRow.caption.hrv",
    detailHref: "/insights/hrv",
  },
  resting_hr: {
    metric: "resting_hr",
    kind: "health-chart",
    types: ["RESTING_HEART_RATE"],
    unit: "bpm",
    yAxisUnit: "bpm",
    titleKey: "charts.restingHeartRate",
    captionKey: "insights.trendsRow.caption.resting_hr",
    detailHref: "/insights/resting-pulse",
  },
  active_energy: {
    metric: "active_energy",
    kind: "health-chart",
    types: ["ACTIVE_ENERGY_BURNED"],
    unit: "kcal",
    yAxisUnit: "kcal",
    titleKey: "charts.activeEnergy",
    captionKey: "insights.trendsRow.caption.active_energy",
    detailHref: "/insights/active-energy",
  },
  flights: {
    metric: "flights",
    kind: "health-chart",
    types: ["FLIGHTS_CLIMBED"],
    unit: "flights",
    yAxisUnit: "flights",
    titleKey: "charts.flights",
    captionKey: "insights.trendsRow.caption.flights",
    detailHref: "/insights/flights-climbed",
  },
  distance: {
    metric: "distance",
    kind: "health-chart",
    types: ["WALKING_RUNNING_DISTANCE"],
    titleKey: "charts.distance",
    captionKey: "insights.trendsRow.caption.distance",
    detailHref: "/insights/walking-distance",
  },
  vo2_max: {
    metric: "vo2_max",
    kind: "health-chart",
    types: ["VO2_MAX"],
    unit: "mL/kg·min",
    yAxisUnit: "mL/kg·min",
    titleKey: "charts.vo2Max",
    captionKey: "insights.trendsRow.caption.vo2_max",
    detailHref: "/insights/cardio-fitness",
  },
  body_temp: {
    metric: "body_temp",
    kind: "health-chart",
    types: ["BODY_TEMPERATURE"],
    titleKey: "charts.bodyTemperature",
    captionKey: "insights.trendsRow.caption.body_temp",
    detailHref: "/insights/body-temperature",
  },
  // Adherence-context findings — no single plottable trend series in
  // this row. A finding on one of these is skipped during selection so
  // the next finding (or the default fallback) takes the slot.
  compliance: null,
  glp1_plateau: null,
  // ── v1.10.0 derived-wellness additive ──
  // The wellness scores are 0–100 composites whose deeper view is the
  // score-anatomy page, not a single plottable trend series in this row.
  readiness: null,
  recovery: null,
  // Glucose reads in the reader's own unit (mg/dL or mmol/L), which this
  // row's unit transform does not cover; its page draws it in that unit,
  // and the finding row links there.
  glucose: null,
};

/**
 * Default chart set when the briefing is empty / unavailable. Mirrors
 * the legacy fixed Trends triple so a cold mount, a web-only account
 * with no findings, or a pre-briefing payload keeps the familiar
 * BP / weight / mood row.
 */
export const DEFAULT_TREND_METRICS: ReadonlyArray<
  DailyBriefingKeyFinding["sourceMetric"]
> = ["bp", "weight", "mood"];

/**
 * Metrics the fallback row reaches for, in order, when a default slot is left
 * out because its module is off. Pulse is a core vital, so a row without mood
 * still paints three charts rather than two.
 */
const FALLBACK_FILL_METRICS: ReadonlyArray<
  DailyBriefingKeyFinding["sourceMetric"]
> = ["pulse"];

/** Max charts the row renders. Three keeps the equal-height 3-up grid. */
export const DEFAULT_TREND_CHART_CAP = 3;

export interface SelectTrendChartsOptions {
  /** Max number of charts to return. Defaults to {@link DEFAULT_TREND_CHART_CAP}. */
  cap?: number;
  /**
   * The record's resolved module map (`GET /api/auth/me` `modules`). A slot
   * whose module is off (`trend:<metric>` in the surface map) is skipped on
   * both the briefing path and the fallback row, and the next eligible
   * metric takes its place. Absent or partial: every slot is eligible.
   */
  modules?: SurfaceModuleMap | null;
  /** Further metrics to leave out, on top of the module map. */
  hiddenMetrics?: ReadonlyArray<DailyBriefingKeyFinding["sourceMetric"]>;
  /**
   * What the record has data for (`/api/insights/presence`). A slot whose
   * series has nothing is skipped like a switched-off one, so the row never
   * holds an empty chart. Absent: every slot is eligible.
   */
  presence?: TrendPresence | null;
}

/** The part of `/api/insights/presence` the row reads. */
export interface TrendPresence {
  metrics: Readonly<Record<string, { count: number }>>;
  hasMood: boolean;
  /**
   * The newest reading per type (`/api/analytics` `lastSeenByType`) and the
   * days the row's charts draw. With both, a measurement slot needs a reading
   * inside that window: `metrics` counts the whole record, so a type with
   * only old readings passed and drew an empty chart. Absent: the count
   * alone decides.
   */
  recent?: {
    lastSeenByType: Readonly<
      Record<string, { lastSeenAt: string } | null | undefined>
    >;
    windowDays: number;
    /** The profile time zone the charts cut their days in. */
    timezone: string;
  } | null;
  /** The account's HRV measure, resolved on the server. */
  hrvMeasure?: HrvMeasure | null;
}

/**
 * Whether a slot's series has data. Mood lives in `MoodEntry`, not in the
 * measurement summaries, so it reads its own flag; every other slot needs a
 * reading on at least one of its types, inside the charts' window when the
 * newest readings are known. The window is the one the chart fetches
 * (`openEndedFetchWindow`): the last `days` local days in the profile time
 * zone, so it starts at the beginning of a day, not at `now - days`.
 */
export function hasTrendData(
  config: TrendChartConfig,
  presence: TrendPresence,
  now: number = Date.now(),
): boolean {
  if (config.kind === "mood") return presence.hasMood;
  const recent = presence.recent;
  const since =
    recent && recent.windowDays > 0
      ? Date.parse(
          openEndedFetchWindow(
            recent.windowDays,
            localDayKeyFor(new Date(now), recent.timezone),
            recent.timezone,
          ).from,
        )
      : null;
  return config.types.some((type) => {
    if ((presence.metrics[type]?.count ?? 0) === 0) return false;
    if (!recent || since === null) return true;
    const last = recent.lastSeenByType[type]?.lastSeenAt;
    return last !== undefined && Date.parse(last) >= since;
  });
}

/**
 * The HRV slot charts the account's HRV measure as the server resolved it
 * (`presence.hrvMeasure`, from `readPrimaryHrvMeasure`), titled with that
 * measure. Without one it charts SDNN, as the slot always did. Every other
 * slot is returned as it is.
 */
function withHrvMeasure(
  config: TrendChartConfig,
  presence: TrendPresence | null | undefined,
): TrendChartConfig {
  if (config.metric !== "hrv") return config;
  const measure = presence?.hrvMeasure ?? "HEART_RATE_VARIABILITY";
  return {
    ...config,
    types: [measure],
    titleKey: HRV_MEASURE_LABEL_KEY[measure],
  };
}

function configsFor(
  metrics: ReadonlyArray<DailyBriefingKeyFinding["sourceMetric"]>,
  cap: number,
  hidden: ReadonlySet<string>,
  modules: SurfaceModuleMap | null | undefined,
  presence: TrendPresence | null | undefined,
): TrendChartConfig[] {
  const seen = new Set<string>();
  const out: TrendChartConfig[] = [];
  for (const metric of metrics) {
    if (out.length >= cap) break;
    if (hidden.has(metric)) continue;
    if (!isSurfaceVisible(`trend:${metric}`, modules)) continue; // module off
    const slot = TREND_CHART_CONFIG[metric];
    if (!slot) continue; // metric has no standalone trend chart
    const config = withHrvMeasure(slot, presence);
    if (presence && !hasTrendData(config, presence)) continue; // no data
    if (seen.has(config.metric)) continue; // dedupe
    seen.add(config.metric);
    out.push(config);
  }
  return out;
}

/**
 * Resolve the Trends-row chart set from a daily briefing.
 *
 * Order follows the briefing's own `keyFindings` ordering (the model
 * emits the most load-bearing finding first). Metrics are deduped on
 * their chart slot and the result is capped. When the briefing is
 * `null`, carries no findings, or every finding maps to a
 * chartless metric, the default BP / weight / mood triple is returned.
 * With `presence`, a slot without data is left out on both paths, so the
 * result can be empty: the row then renders nothing.
 */
export function selectTrendCharts(
  briefing: DailyBriefing | null | undefined,
  options: SelectTrendChartsOptions = {},
): TrendChartConfig[] {
  const cap = Math.max(1, options.cap ?? DEFAULT_TREND_CHART_CAP);
  const hidden = new Set<string>(options.hiddenMetrics ?? []);

  const findingMetrics =
    briefing?.keyFindings?.map((f) => f.sourceMetric) ?? [];
  const fromBriefing = configsFor(
    findingMetrics,
    cap,
    hidden,
    options.modules,
    options.presence,
  );

  if (fromBriefing.length > 0) {
    return fromBriefing;
  }

  return configsFor(
    [...DEFAULT_TREND_METRICS, ...FALLBACK_FILL_METRICS],
    cap,
    hidden,
    options.modules,
    options.presence,
  );
}
