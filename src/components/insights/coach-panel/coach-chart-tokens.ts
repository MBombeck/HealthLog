/**
 * Which charts accompany a Coach answer, and how each is titled. Split out
 * of `chat-bubble.tsx`: the token allowlist and its provenance pairing grow
 * with every metric the Coach can ground on, the bubble only renders them.
 */
import {
  parseChartTokens,
  tokenToMetric,
  type ChartToken,
} from "@/lib/insights/chart-tokens";
import type { CoachProvenanceMetric } from "@/lib/ai/coach/provenance-metric";
import { translateOrNull } from "@/lib/i18n/translate-code";

/**
 * Coach accompanying charts: the renderer half.
 *
 * The chart-token mechanism (`chart-tokens.ts`) was prepared for the
 * Insights prose but its render path was never wired for the Coach —
 * `stripChartTokens` cleaned tokens out of the prose, but `parseChartTokens`
 * had no caller, so a `metric:<TYPE>` token the model emitted rendered no
 * chart. This map activates the render half for the Coach.
 *
 * Each entry pairs an allowlisted chart token with the Coach provenance
 * TOPIC that the snapshot stamps when it actually drew on that metric. A
 * chart only renders when its topic is present in `metricSource.metrics`, so
 * the series is grounded twice over: the closed allowlist drops a
 * hallucinated token, and the provenance intersect drops a metric the turn
 * never saw (and which therefore has no data). The chart itself self-fetches
 * the user's real series from `/api/measurements` — the model never emits a
 * data point.
 *
 * Only MeasurementType-backed tokens that render through the generic,
 * self-fetching `<HealthChart>` are listed. The synthetic `metric:MOOD`
 * token (served by a separate `<MoodChart>`) and the allowlist's reserved
 * score classes are intentionally omitted.
 *
 * The prompt clause that tells the model it MAY emit one such token is a
 * separate concern (the narrative/prompt workstream); this is render-only,
 * provider-agnostic (it reads the plain inline token, so it works for every
 * provider including the codex inline-text path), and a graceful no-op when
 * no grounded token is present.
 */
const CHART_TOKEN_PROVENANCE: Partial<
  Record<ChartToken, CoachProvenanceMetric>
> = {
  "metric:WEIGHT": "weight",
  "metric:BLOOD_PRESSURE_SYS": "bp",
  "metric:BLOOD_PRESSURE_DIA": "bp",
  "metric:PULSE": "pulse",
  "metric:BODY_FAT": "body_fat",
  "metric:SLEEP_DURATION": "sleep",
  "metric:ACTIVITY_STEPS": "steps",
  "metric:BLOOD_GLUCOSE": "glucose",
  "metric:TOTAL_BODY_WATER": "total_body_water",
  "metric:EXTRACELLULAR_WATER": "extracellular_water",
  "metric:INTRACELLULAR_WATER": "intracellular_water",
  "metric:NERVE_RESPONSE_SCORE": "nerve_response_score",
  "metric:BONE_MASS": "bone_mass",
  "metric:OXYGEN_SATURATION": "spo2",
  "metric:HEART_RATE_VARIABILITY": "hrv",
  "metric:RESTING_HEART_RATE": "resting_hr",
  "metric:ACTIVE_ENERGY_BURNED": "active_energy",
  "metric:FLIGHTS_CLIMBED": "flights",
  "metric:WALKING_RUNNING_DISTANCE": "distance",
  "metric:VO2_MAX": "vo2_max",
  "metric:BODY_TEMPERATURE": "body_temp",
  "metric:FAT_FREE_MASS": "fat_free_mass",
  "metric:FAT_MASS": "fat_mass",
  "metric:MUSCLE_MASS": "muscle_mass",
  "metric:LEAN_BODY_MASS": "lean_body_mass",
  "metric:BODY_MASS_INDEX": "bmi",
  "metric:VISCERAL_FAT": "visceral_fat",
  "metric:SKIN_TEMPERATURE": "skin_temp",
  "metric:RESPIRATORY_RATE": "respiratory_rate",
  "metric:PULSE_WAVE_VELOCITY": "pulse_wave_velocity",
  "metric:VASCULAR_AGE": "vascular_age",
  "metric:WALKING_HEART_RATE_AVERAGE": "walking_hr",
  "metric:WALKING_ASYMMETRY": "walking_asymmetry",
  "metric:WALKING_DOUBLE_SUPPORT": "walking_double_support",
  "metric:WALKING_STEP_LENGTH": "walking_step_length",
  "metric:WALKING_SPEED": "walking_speed",
  "metric:AUDIO_EXPOSURE_ENV": "audio_env",
  "metric:AUDIO_EXPOSURE_HEADPHONE": "audio_headphone",
  "metric:AUDIO_EXPOSURE_EVENT": "audio_event",
  "metric:TIME_IN_DAYLIGHT": "daylight",
  "metric:SCREEN_TIME": "screen_time",
  "metric:SCREEN_TIME_EVENING": "screen_time_evening",
};

/** Max charts rendered under a single Coach turn (keeps the reply scannable). */
const MAX_COACH_CHARTS = 2;

/**
 * Pure selection of the chart tokens to render under an assistant turn:
 * allowlist-parsed, intersected with the turn's grounded provenance topics,
 * de-duplicated by metric, and capped. Exported for unit tests so the
 * grounding contract is pinned without standing up the chart component.
 *
 * `shownDomains` are the domains of the result tables the answer
 * shows under the prose; a token for one of them is dropped, since the
 * turn's own table (and its chart) already shows that metric.
 */
export function selectCoachChartTokens(
  content: string,
  metrics: readonly CoachProvenanceMetric[] | undefined,
  shownDomains?: ReadonlySet<string>,
): ChartToken[] {
  const grounded = new Set(metrics ?? []);
  const out: ChartToken[] = [];
  const seen = new Set<string>();
  for (const token of parseChartTokens(content)) {
    const topic = CHART_TOKEN_PROVENANCE[token];
    if (!topic || !grounded.has(topic)) continue;
    if (shownDomains?.has(topic)) continue;
    const metric = tokenToMetric(token);
    if (seen.has(metric)) continue;
    seen.add(metric);
    out.push(token);
    if (out.length >= MAX_COACH_CHARTS) break;
  }
  return out;
}

/**
 * Chart tokens whose canonical measurement-type label has no dedicated
 * `measurements.type*` key — route them to the closest existing key so the
 * chart header reads cleanly rather than echoing the raw enum.
 */
const CHART_TITLE_KEY_OVERRIDE: Record<string, string> = {
  BLOOD_PRESSURE_SYS: "measurements.typeBloodPressure",
  BLOOD_PRESSURE_DIA: "measurements.typeBloodPressure",
};

/** Localised chart header for a MeasurementType, mirroring the snapshot's
 *  `measurements.type<Camel>` convention with a readable fallback. */
export function coachChartTitle(
  metric: string,
  t: (key: string, vars?: Record<string, string | number>) => string,
): string {
  const override = CHART_TITLE_KEY_OVERRIDE[metric];
  if (override) {
    const resolved = translateOrNull(t, override);
    if (resolved !== null) return resolved;
  }
  const camel = metric
    .toLowerCase()
    .split("_")
    .map((part, i) =>
      i === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join("");
  const key = `measurements.type${camel.charAt(0).toUpperCase()}${camel.slice(1)}`;
  return translateOrNull(t, key) ?? metric.replace(/_/g, " ").toLowerCase();
}
