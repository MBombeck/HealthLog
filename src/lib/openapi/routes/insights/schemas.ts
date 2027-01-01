/**
 * OpenAPI route table — dashboard snapshot, comprehensive insights, analytics range, metric status, derived metrics, correlations.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`.
 * Schemas come from `src/lib/validations/*` where shared with the
 * runtime request parsing, so the wire contract stays single-source.
 */
import { ADULT_RESTING_PULSE } from "@/lib/analytics/resting-pulse-range";
import { TILE_ATTENTION_REASONS } from "@/lib/dashboard/tile-priority";
import {
  COMPARISON_BANDS,
  COMPARISON_SIDES,
} from "@/lib/dashboard/tile-comparison";
import { dashboardScorePillarsExample } from "@/lib/openapi/examples";
import { recoveryEmptySchema } from "../recovery-empty";
import { hrvMeasureSchema } from "../hrv-measure";
import { trendSentiment, trendVerdict } from "../trend-verdict";
import { z } from "zod/v4";
import { locales } from "@/lib/i18n/config";
import { measurementSourceEnum, measurementTypeEnum } from "../shared";
import { METRIC_STATUS_IDS } from "@/lib/insights/metric-status-registry";
import {
  DERIVED_METRIC_IDS,
  VITALS_BASELINE_TYPES,
  SAME_TIME_BASELINE_TYPES,
} from "@/lib/insights/derived/registry";
import {
  DERIVED_MAX_WINDOW_DAYS,
  SPARKLINE_MAX_POINTS,
} from "@/lib/insights/derived/types";
import { ANALYTICS_RANGES } from "@/lib/analytics/range-delta";
import {
  namedChainSchema,
  namedChainsPutSchema,
  providerChainPutSchema,
} from "@/lib/validations/ai-provider";
import { PROVIDER_CHAIN_TYPES } from "@/lib/ai/provider-chain";
import { AI_CAPABILITY_KEYS } from "@/lib/ai/capabilities/types";
import { PERIOD_DAYS } from "@/lib/insights/narrative/period-narrative";
import { aiCapabilityState } from "../profile";
import {
  SCORE_HISTORY_IDS,
  SCORE_HISTORY_MAX_DAYS,
} from "@/lib/insights/score-history-ids";
import { isoDateTime } from "@/lib/validations/datetime";

/** The `?locale=` override the narrated reads accept. */
const localeOverride = z
  .enum(locales)
  .optional()
  .describe(
    "Optional UI-locale override, any language the app ships; defaults to the session locale.",
  );

/** The retrospective periods the narrative route accepts, read off the engine. */
const NARRATIVE_PERIOD_VALUES = Object.keys(PERIOD_DAYS);

// v1.8.7.1 — generic per-HealthKit-metric assessment. The query enum is
// derived from the same registry the route validates against, so the
// spec, the route, and the cache scope cannot drift. The seven
// specialised metrics (weight / blood-pressure / pulse / bmi / mood /
// medication-compliance) keep their own routes and are NOT accepted here.
export const metricStatusQuery = z
  .object({
    metric: z
      .enum(METRIC_STATUS_IDS as [string, ...string[]])
      .describe(
        "HealthKit metric id to assess (e.g. RESTING_HEART_RATE, SLEEP_DURATION). Closed enum: an unknown id 422s. The seven specialised metrics are served by their own routes and are not accepted here.",
      ),
    locale: localeOverride,
  })
  .meta({ id: "MetricStatusQuery" });

export const metricStatusResponse = z
  .object({
    hasProvider: z
      .boolean()
      .describe(
        "Whether a configured AI provider exists for the record: provider presence and nothing else. It is never false because the operator switched notes off or consent is missing; `ai` says that.",
      ),
    text: z
      .string()
      .nullable()
      .describe(
        "The assessment note (plain text, rendered as React text children). Null while a first generation is preparing, when the metric has insufficient data, and whenever the `statusText` capability is unavailable (see `ai`).",
      ),
    cached: z
      .boolean()
      .describe("True when `text` is served from cache (incl. last-good)."),
    updatedAt: isoDateTime()
      .nullable()
      .describe("When the served assessment was generated; null when none."),
    preparing: z
      .boolean()
      .optional()
      .describe(
        "True when a first assessment is being generated out of band and no prior text exists yet — the client polls until it lands.",
      ),
    revalidating: z
      .boolean()
      .optional()
      .describe(
        "True when `text` is served from last-good cache (stale-while-revalidate) while a fresh generation is in flight. The payload is otherwise terminal; the client keeps polling on `preparing || revalidating` (bounded) so the open card upgrades to the warmed assessment without a remount.",
      ),
    insufficient: z
      .boolean()
      .optional()
      .describe(
        "True when the metric has no readings; no assessment is generated (no LLM call). The card shows its insufficient-data state. Still computed while `ai` is unavailable.",
      ),
    ai: aiCapabilityState.describe(
      "The `statusText` capability behind the note. While it is unavailable the note is null, `preparing` is false, the cache is not read and nothing is warmed.",
    ),
  })
  .meta({
    id: "MetricStatusResponse",
    description:
      "Generic per-metric assessment envelope. Identical shape to the seven specialised `*-status` cards so the `InsightStatusCard` consumes it unchanged. Read-only + stale-while-revalidate: a cache miss warms a generation out of band and serves the last-good text meanwhile.",
  });

// v1.10.0 — generic derived-wellness-metric route. The query enum is
// derived from the same registry the route validates against, so spec +
// route + cache scope cannot drift. `type` sub-targets the single
// measurement type a baseline metric works over.

/**
 * Every value the `type` query parameter accepts, assembled from the two
 * registry sets that define one: `VITALS_BASELINE` bands a single vital,
 * `SAME_TIME_BASELINE` compares one cumulative day metric against the same
 * hour of a typical day. Published as one enum because `type` is a single
 * parameter shared by both metrics — a client picks the subset that belongs
 * to the `metric` it names.
 *
 * Built from the registry rather than restated here, so a type added to
 * either engine reaches the published contract in the same commit.
 * `derived-type-enum-sync.test.ts` pins the equality.
 */
export const DERIVED_TYPE_PARAM_VALUES: string[] = [
  ...VITALS_BASELINE_TYPES,
  ...SAME_TIME_BASELINE_TYPES,
];

/** 1.50 (`insights.score-detail-v2`) — the reading behind one part of a score. */
export const scoreObserved = z
  .object({
    value: z.number().describe("The reading, in `unit`."),
    unit: z
      .string()
      .describe(
        "Unit token: `bpm`, `ms`, `breaths/min`, `score`, `min` (a duration), `%`, `clock` (minutes after local midnight), `sd-min` (a spread in minutes), or a pillar's own unit (`mmHg`, `mmol/L`, `mg/dL`, `steps/day`, `min/week`, `min/night`, `ratio`).",
      ),
    asOf: z
      .string()
      .describe(
        "When the reading is from: an ISO 8601 instant, or the local day / wake day (`YYYY-MM-DD`) for a night or a day figure.",
      ),
  })
  .meta({ id: "ScoreObserved" });

/** 1.50 (`insights.score-detail-v2`) — the person's usual for one part. */
export const scoreUsual = z
  .object({
    value: z
      .number()
      .describe("The person's usual, in the part's `observed.unit`."),
  })
  .meta({ id: "ScoreUsual" });

const scorePartReadingFields = {
  observed: scoreObserved
    .nullable()
    .optional()
    .describe(
      "1.50 (`insights.score-detail-v2`) — what the part was scored from; null when the part has no value.",
    ),
  usual: scoreUsual
    .nullable()
    .optional()
    .describe(
      "1.50 (`insights.score-detail-v2`) — the person's usual in the same unit (baseline centre, window mean, habitual midpoint); null where there is none.",
    ),
};

export const derivedMetricQuery = z
  .object({
    metric: z
      .enum(DERIVED_METRIC_IDS as [string, ...string[]])
      .describe(
        "Derived-metric id to compute (e.g. VITALS_BASELINE, FITNESS_AGE, VASCULAR_AGE_DELTA, HRV_BALANCE, BMI, READINESS). Closed enum: an unknown id 422s. Metrics whose compute has not yet landed return an `insufficient` value with reason `not_implemented`.",
      ),
    type: z
      .enum(DERIVED_TYPE_PARAM_VALUES as [string, ...string[]])
      .optional()
      .describe(
        "The single measurement type a baseline metric works over. `VITALS_BASELINE` takes one of the eleven vitals (`RESTING_HEART_RATE` through `WEIGHT`; defaults to `RESTING_HEART_RATE`). `SAME_TIME_BASELINE` takes one of the four cumulative day metrics — `ACTIVITY_STEPS`, `ACTIVE_ENERGY_BURNED`, `WALKING_RUNNING_DISTANCE`, `FLIGHTS_CLIMBED`. Ignored by the composite metrics. A type the named metric does not support yields an `insufficient` value rather than a 422, so client metric combinations stay forgiving.",
      ),
    windowDays: z.coerce
      .number()
      .int()
      .min(1)
      .max(DERIVED_MAX_WINDOW_DAYS)
      .optional()
      .describe(
        `Trailing window the metric summarises, in days (1–${DERIVED_MAX_WINDOW_DAYS}). Omit it and each metric keeps its own default — 14 days for the wellness-score trend, 30 for the vitals baselines, 90 for BMI, 180 for cardio fitness, 365 for the vascular-age delta. A value outside the range is a 422, never a silent clamp; the ceiling is where the derived tier stops resolving against DAY rollup buckets and would fall back to an uncapped raw read. Always read \`provenance.windowDays\` back: it is the window the engine ACTUALLY used, and \`HEALTH_SCORE\` composes fixed per-pillar windows and reports the widest of them rather than the one you asked for. The window is a request, not a promise about coverage — \`coverage.historyDays\` is how many days of record actually backed the answer, and it is smaller than \`windowDays\` for anyone whose history is shorter than the window. Not accepted on the batch route, which always runs the engine defaults.`,
      ),
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe(
        "1.50 (`insights.score-detail-v2`) — the local calendar day (`YYYY-MM-DD`, the account's zone) a score page shows, for READINESS, SLEEP_SCORE, HEALTH_SCORE, STRESS_SCORE and STRAIN_SCORE: `detail` then describes that day. Absent: the newest scored day. A day outside the page's 30-day window (today and the 29 days before it), or on another metric, is a 422. The rest of the response is the score as it stands now either way.",
      ),
    locale: localeOverride,
  })
  .meta({ id: "DerivedMetricQuery" });

/** 1.51 — the name of a score part, added per request (`for-client.ts`). */
const scorePartLabel = z
  .string()
  .nullable()
  .optional()
  .describe(
    "1.51 — the part's name in the response language. Show it as given, never `key`; null only for a part the server itself has no name for.",
  );

/**
 * The `RECOVERY_SCORE` / `STRESS_SCORE` / `STRAIN_SCORE` value object.
 *
 * Modelled here because the free-form `value` record left every derived
 * metric's payload shape undocumented, and a client reading the DTO could not
 * see that `series`, `daysInWindow` and `asOf` were already on the wire.
 *
 * Nothing `$ref`s it — `value` has to stay an open record while one route
 * serves eighteen differently-shaped value objects — so it is registered in
 * the forced-components slot in `../index.ts`, the same slot `Medication` and
 * `CoachPrefs` use. Its fields are held against the runtime interface by
 * `derived-wellness-value-contract.test.ts`, so the published shape cannot
 * drift away from what the engine actually returns.
 *
 * STILL OPAQUE, and known to be: the value shapes of `VITALS_BASELINE` (prose
 * only, in the `value` description), `FITNESS_AGE`, `VASCULAR_AGE_DELTA`,
 * `HRV_BALANCE`, `BMI`, `COINCIDENT_DEVIATION`,
 * `TRAJECTORY`, `SAME_TIME_BASELINE`, `SIX_MINUTE_WALK_BAND`, `HEALTH_SCORE`
 * and the three fixed-type baselines. Each is a TypeScript interface next to
 * its engine under `src/lib/insights/derived/`; modelling them is a schema per
 * engine and belongs in its own change rather than riding along here.
 */
export const wellnessScoreValue = z
  .object({
    score: z.number().int().describe("The latest persisted 0–100 score."),
    band: z
      .enum(["green", "yellow", "red"])
      .describe(
        "Server's verdict on the score. Direction-aware: recovery bands high-is-good, stress and strain invert, so a client must never re-band the number itself.",
      ),
    trendDelta: z
      .number()
      .int()
      .nullable()
      .describe(
        "Score minus the mean of the earlier days in the window; null when the window holds only one day.",
      ),
    daysInWindow: z
      .number()
      .int()
      .describe(
        "Days that actually carried a score inside the window. Compare against `provenance.windowDays` — a shorter record answers a wide request with fewer days, and this is where that shows.",
      ),
    asOf: isoDateTime().describe("`measuredAt` of the latest score."),
    fresh: z
      .boolean()
      .describe(
        "1.51 — whether the score still stands for now. Recovery: it is today's. Stress and strain describe a whole day, so yesterday's is the newest there can be; until local noon the day before still stands. False: show an empty ring face, no band, no sentence, at most 'last {score} on {asOfDay}', as for `ReadinessValue.fresh`.",
      ),
    asOfDay: z
      .string()
      .describe(
        "1.51 — the local day (`YYYY-MM-DD`) the latest score describes; for recovery the wake day.",
      ),
    series: z
      .array(z.number())
      .describe(
        `Trailing scores, oldest → newest, capped at ${SPARKLINE_MAX_POINTS} points however wide the window is. For RECOVERY these are the canonical per-night values: a worn band and the server's own proxy write the same night on different clocks, and the server collapses them to one value per night before this array is built.`,
      ),
    anchor: z
      .enum(["personal", "population"])
      .nullable()
      .optional()
      .describe(
        "STRAIN only — whether this score was judged against the user's own training history or the cold-start population reference. Null for recovery and stress.",
      ),
    components: z
      .array(
        z.object({
          key: z
            .string()
            .describe(
              "Contributor id, e.g. rhr / hrv / sleep: the parts of `ReadinessValue`, held back from older apps by the same rule.",
            ),
          label: scorePartLabel,
          value: z
            .number()
            .nullable()
            .describe("0–100 sub-score, null when the input was missing."),
          weight: z
            .number()
            .describe("Effective weight after redistributing missing inputs."),
        }),
      )
      .nullable()
      .optional()
      .describe(
        "RECOVERY only, and only when the canonical value is the server's computed proxy — a device-native recovery percentage is not our blend and carries no decomposition.",
      ),
    device: z
      .object({
        value: z
          .number()
          .describe("The device's latest day strain on its own scale."),
        scaleMax: z
          .number()
          .describe("Top of the device scale (21 for WHOOP day strain)."),
      })
      .nullable()
      .optional()
      .describe(
        "STRAIN only — present when no computed strain score exists in the window and the score is served from the device's own DAY_STRAIN instead. `score` is then `value` as a 0–100 share of `scaleMax`. Absent when the computed proxy is the source.",
      ),
    origin: z
      .enum(["estimate", "device", "computed"])
      .describe(
        "1.50 (feature `insights.score-origin`) — whose number this is, resolved on the server: `estimate` for a value HealthLog works out from heart data alone (stress, the computed strain), `computed` for a score HealthLog blends from several inputs (the recovery proxy, whose parts are `components`), `device` for a vendor's own number (a WHOOP, Oura or Polar recovery, a device's day strain). Label the tile from it; do not infer it from `components`, `device` or `provenance`.",
      ),
    deviceSource: z
      .string()
      .nullable()
      .describe(
        "The measurement source of a `device` value (`WHOOP`, `OURA`, `POLAR`, `GARMIN`, …, the spelling of `Measurement.source`); null for `estimate` and `computed`.",
      ),
  })
  .meta({ id: "WellnessScoreValue" });

/**
 * The `SLEEP_SCORE` value, published beside `WellnessScoreValue` for the same
 * reason (the derived envelope's `value` is an open record). Held to the
 * engine's emitted object by `derived-sleep-value-contract.test.ts`.
 */
export const sleepScoreValue = z
  .object({
    score: z.number().int().describe("The composite 0–100 sleep score."),
    band: z
      .enum(["green", "yellow", "red"])
      .describe("Server's verdict on the score; never re-band it client-side."),
    night: z
      .string()
      .describe("Wake day (YYYY-MM-DD, user's zone) of the night scored."),
    fresh: z
      .boolean()
      .describe(
        "True when `night` is the night that ended this morning (its wake day is the user's local today). Otherwise the score is the last scorable night's, shown with its date and without a band, never as today's.",
      ),
    asleepMinutes: z
      .number()
      .int()
      .describe("Whole minutes asleep that night."),
    inBedMinutes: z
      .number()
      .int()
      .nullable()
      .describe("Whole minutes in bed, null when no in-bed signal exists."),
    subScores: z
      .array(
        z.object({
          key: z
            .enum([
              "sufficiency",
              "efficiency",
              "consistency",
              "timing",
              "composition",
            ])
            .describe("Sub-score id."),
          label: scorePartLabel,
          value: z
            .number()
            .nullable()
            .describe(
              "0–100 sub-score; null when the data cannot support it (dropped from the blend, never 0).",
            ),
          weight: z
            .number()
            .describe(
              "Effective weight after redistributing missing sub-scores.",
            ),
          gap: z
            .enum(["few_nights", "no_main_sleep"])
            .optional()
            .describe(
              "Only on a null `consistency` / `timing`: why it is withheld. `few_nights` — fewer than `rhythmMinNights` nights in the window have a main sleep on the clock (count in `rhythmNights`); `no_main_sleep` — the latest day had only a daytime nap. Absent otherwise.",
            ),
          ...scorePartReadingFields,
        }),
      )
      .describe("All five sub-scores, present and dropped."),
    windowNights: z.number().int().describe("Scorable nights in the window."),
    rhythmNights: z
      .number()
      .int()
      .describe(
        "Nights in the window with a main sleep placed on the clock — what consistency and timing are computed from. A daytime nap is not one; a short night is.",
      ),
    rhythmMinNights: z
      .number()
      .int()
      .describe(
        'How many `rhythmNights` consistency and timing need before they are scored; below it they carry `gap: "few_nights"`.',
      ),
    series: z
      .array(z.number())
      .describe(
        `Score of every scorable night in the window, oldest → newest, capped at ${SPARKLINE_MAX_POINTS} points; the last point is \`score\`.`,
      ),
  })
  .meta({ id: "SleepScoreValue" });

/**
 * The `READINESS` value, published beside `SleepScoreValue` for the same
 * reason. Held to the dispatcher's emitted object by
 * `insights/derived/__tests__/readiness-freshness.test.ts`. `fresh` and
 * `asOfDay` (1.50) say which day the blend rests on.
 */
export const readinessValue = z
  .object({
    score: z
      .number()
      .int()
      .describe(
        "The 0–100 readiness blend. Only a statement about today when `fresh` is true; otherwise it is the readiness the nightly job stored for `asOfDay`, never a live blend of inputs from different days.",
      ),
    band: z
      .enum(["green", "yellow", "red"])
      .describe(
        "Server's verdict on the score (green from 70, yellow from 50); never re-band it client-side. Not to be shown when `fresh` is false.",
      ),
    components: z
      .array(
        z.object({
          key: z
            .enum([
              "rhr",
              "hrv",
              "sleep",
              "respiratory",
              "mood",
              "load",
              "sleepDebt",
              "temperature",
              "spo2",
            ])
            .describe(
              "Contributor id. 1.51 adds `load` (the 7-day against the 42-day training load), `sleepDebt` (the five-night balance) and the two dampers `temperature` and `spo2`, which carry weight 0 and only take points off the blend when outside the person's band. Over Bearer these four come only to a client that names `insights.readiness-night-parts` in `X-HealthLog-Hero-Item-Kinds`; the score and every `weight` stay the ones of the full blend, so the weights of the others then add up to less than 1.",
            ),
          label: scorePartLabel,
          value: z
            .number()
            .nullable()
            .describe(
              "0–100 contribution; null when the input is missing (dropped from the blend, never 0).",
            ),
          weight: z
            .number()
            .describe(
              "Effective weight after redistributing missing contributors; 0 on a damper.",
            ),
          ...scorePartReadingFields,
        }),
      )
      .describe(
        "Every contributor, present and dropped: the seven weighted parts, then the two dampers. When `fresh` is false none carries a value: the stored day keeps no breakdown.",
      ),
    series: z
      .array(z.number())
      .optional()
      .describe(
        `The blend's stored nightly course, oldest → newest, capped at ${SPARKLINE_MAX_POINTS} points.`,
      ),
    asOfDay: z
      .string()
      .describe(
        "1.50 — the local day (YYYY-MM-DD, the account's zone) `score` belongs to. Today when `fresh` is true; otherwise the wake day of the last readiness stored for a day before today, never today. A readiness that is not fresh stays on the wire all day, also once too few inputs remain to blend.",
      ),
    fresh: z
      .boolean()
      .describe(
        '1.50 — true when every input the account still delivers (resting pulse, HRV, respiratory rate, the scored night) is from the reader\'s today. An input last seen before yesterday, or yesterday after local noon, is left out of the blend instead of holding it stale; mood never counts. When false, show no number, no band and no sentence about readiness, at most "last {score} on {asOfDay}".',
      ),
  })
  .meta({ id: "ReadinessValue" });

/** One health-score pillar on the dashboard snapshot (1.50). */
export const dashboardScorePillar = z
  .object({
    id: z.enum([
      "BLOOD_PRESSURE",
      "GLYCAEMIA",
      "ACTIVITY",
      "SLEEP",
      "ADIPOSITY",
      "WELLBEING",
      "LIPIDS",
    ]),
    label: z.string().describe("The pillar's name in the response language."),
    value: z
      .number()
      .int()
      .min(0)
      .max(100)
      .nullable()
      .describe(
        "The pillar's own 0–100 score when it counted toward the health score; null when it did not.",
      ),
    band: z
      .enum(["green", "yellow", "red"])
      .nullable()
      .optional()
      .describe(
        "1.50 (feature `insights.score-origin`) — the pillar's own band, resolved on the server from its score by the rule every HealthLog score follows (green from 70, yellow from 50). Null when the pillar did not count. Draw the pillar from this, never from thresholds of your own. Optional so older cached snapshots stay valid.",
      ),
    reason: z
      .string()
      .nullable()
      .describe(
        'Why the pillar did not count, worded as the web panel words it ("Not tracked", "Not enough recent eligible data"). Null when it counted. A WELLBEING pillar held back for safety signposting says so in a neutral label ("Not counted after your last check-in"); the support it points to is on the Mental wellbeing page.',
      ),
    reasonCode: z
      .string()
      .nullable()
      .describe(
        "The machine reason behind `reason` (`not_tracked`, `stale`, `crisis_signposting`, ...); null when it counted. For branching only, never for display.",
      ),
    weight: z
      .number()
      .min(0)
      .max(1)
      .nullable()
      .optional()
      .describe(
        "1.50 (feature `insights.score-origin`) — the pillar's share of the health score, 0..1, the weight the scorer used (every counted pillar weighs the same: the score is their plain mean). Null when the pillar did not count. Optional so older cached snapshots stay valid.",
      ),
  })
  .meta({ id: "DashboardScorePillar" });

export const derivedCoverage = z
  .object({
    requiredInputs: z
      .number()
      .int()
      .describe("Inputs the metric wants (its full input set)."),
    presentInputs: z
      .number()
      .int()
      .describe("Inputs actually present in the user's data."),
    historyDays: z
      .number()
      .int()
      .describe(
        "Distinct days of history backing the value (the gating floor).",
      ),
    missing: z
      .array(z.string())
      .describe(
        "Named inputs still missing — drives the 'track N more' nudge.",
      ),
  })
  .meta({ id: "DerivedCoverage" });

export const derivedConfidence = z
  .object({
    score: z
      .number()
      .describe(
        "0..100 confidence; feeds the shared coverage meter unchanged.",
      ),
    band: z
      .enum(["high", "medium", "low", "draft"])
      .describe("Confidence band the meter renders."),
  })
  .meta({ id: "DerivedConfidence" });

export const derivedProvenance = z
  .object({
    inputs: z
      .array(z.string())
      .describe("Named inputs that actually backed the value."),
    source: z
      .enum(["DAY", "WEEK", "MONTH", "YEAR", "live", "none"])
      .describe(
        "Granularity the dominant read resolved against. 'live' = a coverage-miss live-SQL fallback; 'none' = no data backed the value.",
      ),
    windowDays: z
      .number()
      .int()
      .describe("Trailing window the value summarises, in days."),
    computedAt: isoDateTime().describe(
      "Compute time (for cache-staleness + the 'as of' chip).",
    ),
  })
  .meta({ id: "DerivedProvenance" });

/**
 * v1.38 — what a Health Score rests on.
 *
 * Declared once and referenced from every surface that carries a score
 * (the full report, the dashboard snapshot's flattened block, the daily
 * digest), so the three cannot drift into describing the same object
 * three different ways.
 *
 * OPTIONAL wherever it appears. It is a new field on shapes that already
 * ship, and a cached snapshot or digest written before this release has
 * no way to grow one; a required field would have made every one of them
 * invalid against the published contract on the day it was published.
 */
/**
 * The health score's two bands, described once for every carrier (the
 * report's composite, the snapshot's hero block, the digest's score).
 */
export const HEALTH_SCORE_BAND_DESCRIPTION =
  "The health score's colour as shipped apps draw it: the worse of the number's own band (green from 70, yellow from 50) and the worst counted pillar's band. An 81 over a red pillar is red here. Unchanged since 1.49; the stored daily score and the \"steady for\" read compare this band. New clients draw `numberBand` instead.";
export const HEALTH_SCORE_NUMBER_BAND_DESCRIPTION =
  "1.50 — the band of the number alone (green from 70, yellow from 50), the rule every other HealthLog score follows. Draw the ring and its word with this, and show `bandSetterLine` beside it when a pillar sits in a worse band. It differs from `band` exactly when `bandSetter` is non-null. Optional: a payload cached before 1.50 lacks it; fall back to `band`.";
export const HEALTH_SCORE_BAND_SETTER_DESCRIPTION =
  "The worst counted pillar when its band is worse than the number's own band (`numberBand`), null otherwise. It is the pillar that makes `band` worse than `numberBand`.";

/** 1.50 — how much each counted pillar weighs in the number. */
export const healthScoreWeights = z
  .array(
    z.object({
      id: z.enum([
        "BLOOD_PRESSURE",
        "GLYCAEMIA",
        "ACTIVITY",
        "SLEEP",
        "ADIPOSITY",
        "WELLBEING",
        "LIPIDS",
      ]),
      weight: z
        .number()
        .min(0)
        .max(1)
        .describe("Share of the number, 0..1; the shares sum to 1."),
    }),
  )
  .meta({
    id: "HealthScoreWeights",
    description:
      "1.50 (feature `insights.score-origin`) — one entry per counted pillar, in `composition` order, with the weight the scorer gave it. The score is the plain mean of the counted pillars, so every weight is 1 / the number counted; a pillar that did not count has no entry. Optional so a composite cached before 1.50 stays valid; the live scorer always sets it.",
  });

export const healthScoreActivityParts = z
  .object({
    decidedBy: z
      .enum(["steps", "exercise"])
      .describe(
        "The part the pillar's score, `observed` and `reference` come from: the higher of the two after the cap.",
      ),
    capped: z
      .boolean()
      .describe(
        "True when the exercise part was held to 50 points above the steps part.",
      ),
    steps: z
      .object({
        score: z.number().int().min(0).max(100),
        stepsPerDay: z.number().int(),
        plateau: z
          .number()
          .int()
          .describe("10,000 steps a day, 8,000 from age 60 (Paluch 2022)."),
      })
      .nullable()
      .describe("Null when fewer than 21 of the 28 days carry steps."),
    exercise: z
      .object({
        score: z
          .number()
          .int()
          .min(0)
          .max(100)
          .describe("0.75 × aerobicScore + 0.25 × strengthScore."),
        aerobicScore: z
          .number()
          .int()
          .min(0)
          .max(100)
          .describe(
            "Moderate plus twice the vigorous minutes a week, against the WHO 2020 150.",
          ),
        strengthScore: z
          .number()
          .int()
          .min(0)
          .max(100)
          .describe("Strength days a week against the WHO 2020 two."),
        moderateMinPerWeek: z.number().int(),
        vigorousMinPerWeek: z.number().int(),
        strengthDaysPerWeek: z.number(),
      })
      .nullable()
      .describe(
        "Null when no training source covers the window: no device exercise minutes in it and no workout in the last 90 days, or a first record later than the window's eighth day.",
      ),
  })
  .meta({
    id: "HealthScoreActivityParts",
    description:
      "1.51 (feature `insights.score-activity-parts`) — the activity pillar's two parts, resolved on the server. The pillar is the higher of the steps part and the exercise part, the exercise part held to 50 points above the steps part, so the number alone cannot say which part it came from. ACTIVITY only; every other pillar omits the key. Render as given, never recompute.",
  });

export const healthScoreBasis = z
  .object({
    domains: z
      .number()
      .int()
      .min(1)
      .describe(
        "Distinct areas of health counted. NOT the length of `composition` — three of the seven pillars share the cardiometabolic area, so a three-pillar score can rest on one area.",
      ),
    recommended: z
      .number()
      .int()
      .describe(
        "How many distinct areas the method recommends. A recommendation, not a floor: a score below it is computed and served, it is just narrower.",
      ),
    tier: z
      .enum(["full", "partial", "minimal"])
      .describe(
        "`full` = at or above the recommended breadth, `partial` = two areas, `minimal` = one. The arithmetic is identical at every tier — the same mean, the same worst-pillar band drag, the same noise floor — so this is the only thing that distinguishes a narrow score from a broad one on the wire. Render it beside the number.",
      ),
    physiological: z
      .boolean()
      .describe(
        "Whether any counted pillar rests on a physiological measurement (blood pressure, glucose, sleep, body shape, cholesterol). False means the score is built from activity and/or wellbeing alone. A statement of scope, not a warning: the score still exists and is still honest about what produced it.",
      ),
  })
  .meta({
    id: "HealthScoreBasis",
    description:
      "What the Health Score rests on, resolved server-side. Present on every score computed from at least one usable pillar; optional on every shape that carries it, so payloads cached before v1.38 stay valid.",
  });

/**
 * 1.50 — the short name every score payload carries for a tile. Server
 * feature `insights.scores-short-labels`.
 */
export const SCORE_SHORT_LABEL_DESCRIPTION =
  "1.50 (`insights.scores-short-labels`) — the score's short name for a tile, a chip or a one-line header (de: Bereitschaft, Schlafscore, Gesundheit, Erholung, Stress, Belastung), worded in the response language from the glossary's `short` form through the score registry. Render it as given; never shorten a score's name on the client.";

// v1.13.2 — per-derived-SCORE assessment text. Additive, non-breaking field
// on the derived response; the iOS field-name contract is LOCKED.
export const derivedAssessment = z
  .object({
    text: z
      .string()
      .describe(
        "Short, non-empty explanation of why the score sits where it does, referencing the score's contributors.",
      ),
    source: z
      .string()
      .describe(
        "'deterministic' for the always-on template text, or 'ai' when warmer provider prose has been cached.",
      ),
    updatedAt: isoDateTime().describe(
      "When the text was produced / last warmed.",
    ),
  })
  .meta({ id: "DerivedAssessment" });

const scoreDetailBand = z.enum(["green", "yellow", "red"]);

/** A score page part's reading: `ScoreObserved` plus its display label. */
export const scoreDetailObserved = z
  .object({
    value: z.number().describe("The reading, in `unit`."),
    unit: z
      .string()
      .describe("Unit token, as on `ScoreObserved`, or a pillar's own unit."),
    asOf: z
      .string()
      .describe("ISO 8601 instant, or the local day (`YYYY-MM-DD`)."),
    label: z
      .string()
      .nullable()
      .describe(
        "Set only where one number cannot say the reading (a blood pressure pair, a lipid panel, a questionnaire total); show it as given.",
      ),
  })
  .meta({ id: "ScoreDetailObserved" });

/** 1.50 (`insights.score-detail-v2`) — the score page's payload. */
export const scoreDetail = z
  .object({
    metric: z
      .enum([
        "READINESS",
        "SLEEP_SCORE",
        "HEALTH_SCORE",
        "STRESS_SCORE",
        "STRAIN_SCORE",
      ])
      .describe("The score."),
    day: z
      .string()
      .describe(
        "The day the page describes (`YYYY-MM-DD`): the `day` asked for, else the newest day with a score, else today.",
      ),
    today: z
      .string()
      .describe("The reader's local today: the last day a page can pick."),
    score: z
      .number()
      .int()
      .nullable()
      .describe(
        "The day's score, the same number as its bar in `days`; null when the day has none.",
      ),
    band: scoreDetailBand
      .nullable()
      .describe(
        "The day's band; colour the ring with it, never re-band. Null with no score, and for a device's own number.",
      ),
    coverage: z
      .object({
        present: z.number().int().describe("Parts that counted that day."),
        required: z.number().int().describe("Parts the score knows."),
      })
      .describe(
        "How many parts made the day's score, counted over the whole blend also when parts are held back from an older app.",
      ),
    comparison: z
      .object({
        mean30: z
          .number()
          .int()
          .nullable()
          .describe("Mean of the window's daily values; null without any."),
      })
      .describe("The one comparison the page shows beside the score."),
    withheld: z
      .array(z.string())
      .describe(
        "The health score's pillar ids held back that day for safety signposting (a questionnaire answer pointing to support). Say so on the page with the way to that support (the mental wellbeing page). Empty for every other score and day.",
      ),
    components: z
      .array(
        z.object({
          key: z
            .string()
            .describe(
              "The part: a readiness contributor (as in `ReadinessValue`), a sleep sub-score, or a health score pillar id.",
            ),
          label: scorePartLabel,
          value: z
            .number()
            .nullable()
            .describe("The part's own 0–100 that day."),
          weight: z
            .number()
            .nullable()
            .describe(
              "Its weight in that day's blend, 0–1; null when not known for a past day.",
            ),
          observed: scoreDetailObserved
            .nullable()
            .describe(
              "What the part was scored from; null when the day keeps no reading (a past health score day).",
            ),
          usual: scoreUsual
            .nullable()
            .describe("The person's usual in the same unit, or null."),
          valuesRoute: z
            .string()
            .nullable()
            .describe(
              "The web path of the part's own page or value list (level 2); the app maps it to its own screen.",
            ),
        }),
      )
      .describe(
        "The day's parts that counted, heaviest first. Empty for stress and strain, which have no parts.",
      ),
    days: z
      .array(
        z.object({
          day: z.string().describe("Local day, `YYYY-MM-DD`."),
          value: z.number().int().describe("The day's score, 0–100."),
        }),
      )
      .describe(
        "The 30-day window's daily values for the bars, oldest first; a day without a score is absent.",
      ),
    method: z
      .object({
        origin: z
          .enum(["computed", "estimate", "device"])
          .describe("Who made the number."),
        inputs: z
          .array(
            z.object({
              key: z.string().describe("The part, as in `components[].key`."),
              label: scorePartLabel,
              weight: z
                .number()
                .nullable()
                .describe("Base weight 0–1; null when parts are not weighted."),
              window: z
                .object({
                  unit: z.enum(["day", "night"]),
                  count: z
                    .number()
                    .int()
                    .describe("The latest days or nights the part reads."),
                  against: z
                    .number()
                    .int()
                    .nullable()
                    .describe(
                      "The days of the person's own baseline it is scored against, or null.",
                    ),
                })
                .describe("What the part reads."),
            }),
          )
          .describe("The inputs, as the criteria rows list them."),
        criteria: z
          .array(
            z.object({
              range: z.object({
                min: z.number().int(),
                max: z.number().int(),
              }),
              band: scoreDetailBand,
            }),
          )
          .describe("The bands, best first; empty for a device's number."),
        minimum: z
          .object({ count: z.number().int(), of: z.number().int() })
          .nullable()
          .describe("The fewest parts a score is made from, or null."),
        standard: z
          .object({ name: z.string(), url: z.string() })
          .nullable()
          .describe("The cited standard."),
        references: z
          .array(
            z.object({
              key: z.string().describe("The input the reference backs."),
              name: z.string(),
              url: z.string(),
            }),
          )
          .describe(
            "The study or guideline behind each input that has one of its own, listed as rows under the standard.",
          ),
      })
      .describe(
        "How the score is made, as criteria rows. Replaces the method prose; render the rows, write no sentence around them.",
      ),
  })
  .meta({
    id: "ScoreDetail",
    description:
      "1.50 (`insights.score-detail-v2`) — one score page for one day, resolved on the server: the day's score and band, the 30-day mean, the window's bars, the day's parts with their reading against the person's usual and a link to their values, and the method. Both clients draw only these values.",
  });

export const derivedMetricResponse = z
  .object({
    metric: z
      .enum(DERIVED_METRIC_IDS as [string, ...string[]])
      .describe("Echoes the requested derived-metric id (tags the union)."),
    status: z
      .enum(["ok", "insufficient"])
      .describe(
        "'ok' carries `value` + `confidence`; 'insufficient' carries `reason` and no value, but still carries `coverage` + `provenance` so the surface renders the same gating UI.",
      ),
    value: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe(
        "Metric-specific value object when status is 'ok'; null when 'insufficient'. The shape is chosen by `metric`, and the record stays open because one route serves eighteen of them. `RECOVERY_SCORE` / `STRESS_SCORE` / `STRAIN_SCORE` return the `WellnessScoreValue` schema — field-by-field in `components.schemas`, including the `series`, `daysInWindow` and `asOf` a client would otherwise have to discover by inspecting a live payload. `SLEEP_SCORE` returns the `SleepScoreValue` schema, including `rhythmNights` and the per-sub-score `gap`. `READINESS` returns the `ReadinessValue` schema, including `fresh` and `asOfDay` (1.50): a readiness that is not fresh rests on an earlier day and is not shown as today's. `VITALS_BASELINE` returns { type, center, low, high, spread, sampleDays, k, series, direction }, where `series` is the trailing per-day means for the inline sparkline and `direction` (v1.43, a `TrendVerdict`) says which way a change of the vital counts for this person, with `center` placed against their own target or a profile default. `SAME_TIME_BASELINE` carries `mode` (v1.50): `hourly` is the hour-by-hour comparison ({ type, unit, timezone, dateKey, asOfHour, todayValue, typicalValue, typicalLow, typicalHigh, delta, percentOfTypical, band, todayCurve, typicalCurve, baselineDays, windowDays }); `daily_total` answers when the source that owns today's total under the person's source order reports one total per day (Garmin, Withings, an import) and carries { type, unit, timezone, dateKey, todayValue, typicalValue, typicalLow, typicalHigh, percentOfTypical, dayRangeReached (`not_yet` / `within` / `above`), source, updatedAt (when today's total last changed on the server), baselineDays, windowDays }: today's running total as last reported against the median and the 25th to 75th percentile of the last 14 complete days, with no hour and no curve. Its gated reasons are `learning_usual_total` (fewer than 7 days with a total) and `no_total_today`. The remaining metrics' value objects are not modelled here yet; their shapes are TypeScript interfaces beside their engines under `src/lib/insights/derived/`.",
      ),
    coverage: derivedCoverage,
    confidence: derivedConfidence
      .nullable()
      .describe("Present when status is 'ok'; null when 'insufficient'."),
    provenance: derivedProvenance,
    reason: z
      .string()
      .nullable()
      .describe(
        "Why the value could not be produced; null when status is 'ok'.",
      ),
    assessment: derivedAssessment
      .nullable()
      .describe(
        "v1.13.2 — short 'why is this score what it is' explanation, keyed to the SAME requested id (only for the per-score ids READINESS, SLEEP_SCORE, RECOVERY_SCORE, STRAIN_SCORE, STRESS_SCORE). Null for any other metric and whenever status !== 'ok'. Always non-empty when present: a deterministic text fills it (so provider-less accounts + the demo always get one) and warmer AI prose overrides it once cached, but only while the `statusText` AI capability is available; otherwise the deterministic text is served and nothing is warmed.",
      ),
    ai: aiCapabilityState
      .optional()
      .describe(
        "The `statusText` capability behind the model-written assessment. Present on the single-metric route; absent on the batch route, whose assessments are always the deterministic text.",
      ),
    shortLabel: z
      .string()
      .nullable()
      .describe(
        `${SCORE_SHORT_LABEL_DESCRIPTION} Set for READINESS, SLEEP_SCORE, RECOVERY_SCORE, STRESS_SCORE and STRAIN_SCORE; null for every other metric.`,
      ),
    detail: scoreDetail
      .nullable()
      .optional()
      .describe(
        "1.50 (`insights.score-detail-v2`) — the score page's payload for READINESS, SLEEP_SCORE, HEALTH_SCORE, STRESS_SCORE and STRAIN_SCORE, for `day` when one is asked; null for every other metric. Present on the single-metric route only.",
      ),
  })
  .meta({
    id: "DerivedMetricResponse",
    description:
      "Flat `Derived<T>` envelope for one derived wellness metric. Pure compute over the rollup tier (no LLM, no narrative). iOS decodes one stable shape and combines values across metrics; coverage/confidence/provenance let it render the same honesty chips.",
  });

// v1.10.0 — batched derived-metric query. The `metrics` CSV carries one
// or more `metric` / `metric:type` tokens; the route fans out server-side
// under a bounded limiter with the profile loaded once, collapsing the
// dashboard's cold-mount fan-out of N single-metric requests into one.
export const derivedBatchQuery = z
  .object({
    metrics: z
      .string()
      .min(1)
      .max(1024)
      .describe(
        "Comma-separated derived-metric tokens. Each is a `<DERIVED_METRIC_ID>` or `<DERIVED_METRIC_ID>:<MeasurementType>` (the colon sub-targets the single measurement type a baseline metric works over — a vital for `VITALS_BASELINE`, a cumulative day metric for `SAME_TIME_BASELINE`; see the `type` parameter on `GET /api/insights/derived`). An unknown id 422s; a `type` outside the MeasurementType enum 422s; at most 24 tokens; duplicates collapse.",
      ),
    locale: localeOverride,
  })
  .meta({ id: "DerivedBatchQuery" });

export const derivedBatchResponse = z
  .object({
    metrics: z
      .record(z.string(), derivedMetricResponse)
      .describe(
        "Map keyed by the per-request token (`<metric>` or `<metric>:<type>`). Each value is the same flat `Derived<T>` envelope the single-metric route returns, so a client decodes one shape and reads back exactly the tokens it asked for.",
      ),
  })
  .meta({
    id: "DerivedBatchResponse",
    description:
      "Batched derived-metric values. One request resolves the whole dashboard grid (the wellness scores + the derived re-frames + one baseline per vital) instead of N concurrent single-metric requests sharing the Prisma pool. Pure compute over the rollup tier — no LLM, no narrative, no cache table.",
  });

// v1.10.0 — FDR-controlled correlation discovery result. One discovered,
// statistically-defensible behaviour → next-day-outcome pair.
export const discoveredCorrelation = z
  .object({
    behaviour: z
      .string()
      .describe("Behaviour channel (lag source), e.g. TIME_IN_DAYLIGHT, MOOD."),
    outcome: z
      .string()
      .describe(
        "Outcome channel (lag target), e.g. SLEEP_DURATION, HEART_RATE_VARIABILITY.",
      ),
    behaviourLabel: z
      .string()
      .optional()
      .describe(
        "The behaviour channel's name: the person's own for a custom metric, translated for `SCREEN_TIME`, `SCREEN_TIME_EVENING`, `MOVEMENT_AWAY` and `MOVEMENT_DISTANCE`. Absent for the channels a client names itself.",
      ),
    outcomeLabel: z
      .string()
      .optional()
      .describe("Display label for a dynamic outcome channel."),
    n: z.number().int().describe("Paired-day count after the lag join (≥ 20)."),
    nEff: z
      .number()
      .optional()
      .describe(
        "v1.42 — effective sample size after serial correlation (Pyper–Peterman), ≤ `n`. The p-value, the shrinkage and the tier use it.",
      ),
    r: z
      .number()
      .describe(
        "Pearson r over the lag-joined daily series, computed on residuals: a linear trend (and, from 120 paired days, one annual harmonic) is removed from both series first (v1.42).",
      ),
    pValue: z
      .number()
      .describe(
        "Two-sided exact Student-t p-value (< 0.05) at the effective sample size.",
      ),
    qValue: z
      .number()
      .describe(
        "Benjamini-Hochberg FDR-adjusted q-value (≤ the surface threshold).",
      ),
    shrunkR: z
      .number()
      .describe(
        "Sample-size-shrunk effect (r shrunk toward null by depth), used for ranking and the effect-size floor. Display still uses raw `r`.",
      ),
    tier: z
      .enum(["high", "moderate", "faint"])
      .describe(
        "Phrasing-confidence tier the narration honours: `faint` is hedged, `high` is stated plainly, `moderate` sits between. A below-floor pair never reaches this list.",
      ),
    interpretation: z
      .string()
      .describe(
        'The finding and the caution as finished sentences in the reader\'s language, complete on their own (`finding` plus "A pattern, not a cause.").',
      ),
    finding: z
      .string()
      .describe(
        "v1.51: the finding alone, for a surface that shows the caution once for a whole list. Show `interpretation` wherever it is not shown.",
      ),
    lagDays: z
      .number()
      .int()
      .describe(
        "Lag in days applied: 1 = behaviour day, outcome the next day; 0 = the environmental channels, whose exposure is the mean of the day before and the day itself, paired with the same day's outcome (v1.42).",
      ),
    window: z
      .enum(["retrospective", "recent"])
      .optional()
      .describe(
        "v1.22 — which window surfaced the pair. Absent on the 180-day scan (retrospective default); `recent` for an emerging early-detection pair.",
      ),
    provisional: z
      .boolean()
      .optional()
      .describe(
        "v1.22 — true for an emerging recent-window pair: fewer days, hedged as provisional rather than established.",
      ),
    patternId: z
      .string()
      .optional()
      .describe("Account-scoped persisted identity for dismissal."),
    canonicalKey: z
      .string()
      .optional()
      .describe("Stable factor + outcome + lag identity."),
    dismissed: z
      .boolean()
      .optional()
      .describe("Server decision to suppress unchanged evidence."),
  })
  .meta({ id: "DiscoveredCorrelation" });

export const correlationPattern = z
  .object({
    id: z.string(),
    canonicalKey: z.string(),
    family: z.string(),
    factorKey: z.string(),
    outcomeKey: z.string(),
    lagDays: z.number().int(),
    sampleSize: z.number().int(),
    effectSize: z.number(),
    pValue: z.number(),
    qValue: z.number().nullable(),
    evidenceHash: z.string(),
    lastComputedAt: z.string(),
    dismissedAt: z.string().nullable(),
  })
  .meta({ id: "CorrelationPattern" });

export const correlationPatternListResponse = z
  .object({ patterns: z.array(correlationPattern) })
  .meta({ id: "CorrelationPatternListResponse" });

export const updateCorrelationPatternRequest = z
  .strictObject({ dismissed: z.boolean() })
  .meta({ id: "UpdateCorrelationPatternRequest" });

export const updateCorrelationPatternResponse = z
  .object({
    id: z.string(),
    canonicalKey: z.string(),
    dismissed: z.boolean(),
    dismissedAt: z.string().nullable(),
    evidenceHash: z.string(),
  })
  .meta({ id: "UpdateCorrelationPatternResponse" });

// v1.22 — one labs ↔ outcome association (point-vs-window over sparse draws).
export const discoveredLabCorrelation = z
  .object({
    lab: z
      .string()
      .describe("`LAB:<analyte>` channel key (display strips the prefix)."),
    outcome: z
      .string()
      .describe(
        "Outcome channel the marker tracks with (WEIGHT, BLOOD_GLUCOSE, BLOOD_PRESSURE_SYS).",
      ),
    n: z
      .number()
      .int()
      .describe("Draws paired with a usable contemporaneous outcome window."),
    r: z
      .number()
      .describe(
        "Pearson r over (draw value, contemporaneous outcome window-mean).",
      ),
    pValue: z.number().describe("Two-sided exact Student-t p-value (< 0.05)."),
    qValue: z
      .number()
      .describe(
        "Benjamini-Hochberg FDR-adjusted q-value (≤ the surface threshold).",
      ),
    windowDays: z
      .number()
      .int()
      .describe("Trailing days each draw's outcome window spanned."),
    interpretation: z
      .string()
      .describe("Conservative, descriptive interpretation — never causal."),
  })
  .meta({ id: "DiscoveredLabCorrelation" });

// v1.22 — rolling early-detection result (recent-window emerging pairs).
export const emergingCorrelationResult = z
  .object({
    emerging: z
      .array(discoveredCorrelation)
      .describe(
        "Recent-window pairs NOT already established retrospectively — the emerging signals (provisional, hedged).",
      ),
    windowDays: z
      .number()
      .int()
      .describe("Trailing window (days) the early pass scanned."),
    minPairs: z
      .number()
      .int()
      .describe("Paired-day floor enforced for the early pass."),
    fdrQ: z
      .number()
      .describe("FDR target the early pass used (tighter than the main scan)."),
    pairsTested: z.number().int().describe("Pairs tested in the early window."),
  })
  .meta({ id: "EmergingCorrelationResult" });

// v1.22 — labs ↔ outcome pass result.
export const labCorrelationResult = z
  .object({
    discovered: z
      .array(discoveredLabCorrelation)
      .describe(
        "Lab ↔ outcome associations surviving the per-pair floor + BH-FDR.",
      ),
    pairsTested: z.number().int().describe("Lab × outcome pairs assessed."),
    fdrQ: z.number().describe("The FDR target the pass used."),
    minDraws: z
      .number()
      .int()
      .describe("Minimum paired-draw count enforced per pair."),
  })
  .meta({ id: "LabCorrelationResult" });

export const correlationDiscoveryResponse = z
  .object({
    discovered: z
      .array(discoveredCorrelation)
      .describe("Pairs surviving n ≥ 20, p < 0.05, AND the BH-FDR control."),
    pairsTested: z
      .number()
      .int()
      .describe("Behaviour × outcome pairs assessed (for the honest footer)."),
    fdrQ: z.number().describe("The FDR target the surface used."),
    minPairs: z
      .number()
      .int()
      .describe("Minimum paired-day count enforced per pair."),
    emerging: emergingCorrelationResult
      .optional()
      .describe(
        "v1.22 — rolling early-detection pass over the trailing window; emerging pairs not yet established retrospectively (no double-count).",
      ),
    labCorrelations: labCorrelationResult
      .optional()
      .describe(
        "v1.22 — labs ↔ outcome associations (each draw vs the contemporaneous outcome window-mean), FDR-controlled; absent-degrading on sparse draws.",
      ),
    findingsBeforeSeasonalAdjustment: z
      .boolean()
      .describe(
        "v1.42 — true when the record held a discovery finding before the engine began removing trend and season from both series. Drives a one-time explanation of why fewer pairs surface; false for every account created since.",
      ),
  })
  .meta({
    id: "CorrelationDiscoveryResponse",
    description:
      "v1.10.0 — FDR-controlled correlation discovery over a curated behaviour × outcome matrix, lagged behaviour → next-day outcome. Only statistically-defensible pairs surface; descriptive, never causal.",
  });

// v1.28.21 — GLP-1 weight-plateau read. Mirrors the fields of the
// server-side detector context (`Glp1PlateauContext`); `plateau` is null
// whenever the detector bows out.
export const glp1PlateauResponse = z
  .object({
    plateau: z
      .object({
        medicationId: z
          .string()
          .describe(
            "Id of the medication the finding is about. Show it on that medication's page only; `drug` is not unique.",
          ),
        drug: z.string().describe('Display drug name ("Mounjaro").'),
        doseValue: z.number().describe("Current dose value (e.g. 7.5)."),
        doseUnit: z.string().describe('Dose unit (e.g. "mg").'),
        doseSince: z
          .string()
          .describe("ISO date (YYYY-MM-DD) the current dose started."),
        daysOnDose: z
          .number()
          .int()
          .describe("Days the user has been on the current dose."),
        weightDeltaKg: z
          .number()
          .describe(
            "Weight delta in kg over the trailing window (negative = loss).",
          ),
        readingsCount: z
          .number()
          .int()
          .describe("Number of weight readings considered."),
      })
      .nullable()
      .describe(
        "Null when no plateau is detected (no active GLP-1 medication, < window days on the current dose, weight still dropping, or fewer than two readings).",
      ),
    windowDays: z
      .number()
      .int()
      .describe("Trailing comparison window in days (currently 21)."),
  })
  .meta({
    id: "InsightsGlp1PlateauResponse",
    description:
      "Deterministic weight-plateau detection for users on an active GLP-1 medication: stable dose for ≥ the window with no weight loss beyond the threshold. Association only — carries no verdict or advice.",
  });

// The seven specialised `*-status` routes accept an optional locale
// override (the metric is fixed by the route path, unlike the generic
// metric-status route which carries it as a query field).
export const insightStatusQuery = z
  .object({
    locale: localeOverride,
  })
  .meta({ id: "InsightStatusQuery" });

// Shared response shape for the five text-bearing specialised status
// routes (blood-pressure, pulse, weight, bmi, mood). Same envelope as
// the generic metric-status card minus the `insufficient` flag, which is
// metric-status-only. Read-only + stale-while-revalidate.
export const insightStatusResponse = z
  .object({
    hasProvider: z
      .boolean()
      .describe(
        "Whether a configured AI provider exists for the record: provider presence and nothing else. It is never false because the operator switched notes off or consent is missing; `ai` says that.",
      ),
    text: z
      .string()
      .nullable()
      .describe(
        "The assessment note (plain text, rendered as React text children). Null while a first generation is preparing, and whenever the `statusText` capability is unavailable (see `ai`).",
      ),
    cached: z
      .boolean()
      .describe("True when `text` is served from cache (incl. last-good)."),
    updatedAt: isoDateTime()
      .nullable()
      .describe("When the served assessment was generated; null when none."),
    preparing: z
      .boolean()
      .optional()
      .describe(
        "True when a first assessment is being generated out of band and no prior text exists yet — the client polls until it lands.",
      ),
    revalidating: z
      .boolean()
      .optional()
      .describe(
        "True when `text` is served from last-good cache (stale-while-revalidate) while a fresh generation is in flight. The client keeps polling on `preparing || revalidating` (bounded) so the open card upgrades to the warmed assessment without a remount.",
      ),
    ai: aiCapabilityState.describe(
      "The `statusText` capability behind the note. While it is unavailable the note is null, `preparing` is false, the cache is not read and nothing is warmed.",
    ),
  })
  .meta({
    id: "InsightStatusResponse",
    description:
      "Specialised per-metric assessment envelope (blood-pressure, pulse, weight, bmi, mood). Identical shape to the generic metric-status card so the `InsightStatusCard` consumes it unchanged. Read-only + stale-while-revalidate: a cache miss warms a generation out of band and serves the last-good text meanwhile.",
  });

// Per-biomarker assessment. The marker is identified by a user-scoped id
// (the generic metric-status route fixes its metric by a closed registry
// enum; biomarkers are user-defined, so the id is a free-form string).
export const biomarkerAssessmentQuery = z
  .object({
    biomarkerId: z
      .string()
      .min(1)
      .max(64)
      .describe(
        "User-scoped biomarker id to assess. A cross-user or unknown id returns an `insufficient` envelope, not a 404 (existence sealed).",
      ),
    locale: localeOverride,
  })
  .meta({ id: "BiomarkerAssessmentQuery" });

export const biomarkerAssessmentResponse = z
  .object({
    hasProvider: z
      .boolean()
      .describe(
        "Whether a configured AI provider exists for the record: provider presence and nothing else. It is never false because the operator switched notes off or consent is missing; `ai` says that.",
      ),
    text: z
      .string()
      .nullable()
      .describe(
        "The assessment note (plain text, rendered as React text children). Null while a first generation is preparing, when the marker has no numeric readings, and whenever the `statusText` capability is unavailable (see `ai`).",
      ),
    cached: z
      .boolean()
      .describe("True when `text` is served from cache (incl. last-good)."),
    updatedAt: isoDateTime()
      .nullable()
      .describe("When the served assessment was generated; null when none."),
    preparing: z
      .boolean()
      .optional()
      .describe(
        "True when a first assessment is being generated out of band and no prior text exists yet — the client polls until it lands.",
      ),
    revalidating: z
      .boolean()
      .optional()
      .describe(
        "True when `text` is served from last-good cache (stale-while-revalidate) while a fresh generation is in flight. The client keeps polling on `preparing || revalidating` (bounded) so the open card upgrades to the warmed assessment without a remount.",
      ),
    insufficient: z
      .boolean()
      .optional()
      .describe(
        "True when the marker has no numeric readings; no assessment is generated (no LLM call). The card is not rendered.",
      ),
    ai: aiCapabilityState.describe(
      "The `statusText` capability behind the note. While it is unavailable the note is null, `preparing` is false, the cache is not read and nothing is warmed.",
    ),
  })
  .meta({
    id: "BiomarkerAssessmentResponse",
    description:
      "Per-biomarker assessment envelope. Identical shape to the generic metric-status card so the `InsightStatusCard` consumes it unchanged. Read-only + stale-while-revalidate: a cache miss warms a generation out of band and serves the last-good text meanwhile; the assessment regenerates only when a new reading lands.",
  });

// The medication-compliance route carries a richer envelope than the
// other six: a `summary` narrative plus a per-medication `text` array,
// instead of a single `text` field.
export const medicationComplianceStatusResponse = z
  .object({
    hasProvider: z
      .boolean()
      .describe(
        "Whether a configured AI provider exists for the record: provider presence and nothing else. It is never false because the operator switched notes off or consent is missing; `ai` says that.",
      ),
    summary: z
      .string()
      .nullable()
      .describe(
        "The overall compliance note (plain text). Null while a first generation is preparing, and whenever the `statusText` capability is unavailable (see `ai`).",
      ),
    medications: z
      .array(
        z
          .object({
            medicationId: z
              .string()
              .describe("The medication this note belongs to."),
            text: z
              .string()
              .describe("Per-medication compliance note (plain text)."),
          })
          .meta({ id: "MedicationComplianceStatusItem" }),
      )
      .describe(
        "Per-medication compliance notes. Empty while preparing or when no medication qualifies.",
      ),
    cached: z
      .boolean()
      .describe(
        "True when the envelope is served from cache (incl. last-good).",
      ),
    updatedAt: isoDateTime()
      .nullable()
      .describe("When the served assessment was generated; null when none."),
    preparing: z
      .boolean()
      .optional()
      .describe(
        "True when a first assessment is being generated out of band and no prior summary exists yet — the client polls until it lands.",
      ),
    revalidating: z
      .boolean()
      .optional()
      .describe(
        "True when the envelope is served from last-good cache (stale-while-revalidate) while a fresh generation is in flight. The client keeps polling on `preparing || revalidating` (bounded).",
      ),
    ai: aiCapabilityState.describe(
      "The `statusText` capability behind the note. While it is unavailable `summary` is null, `medications` is empty, `preparing` is false, the cache is not read and nothing is warmed.",
    ),
  })
  .meta({
    id: "MedicationComplianceStatusResponse",
    description:
      "Medication-compliance assessment envelope. Unlike the other six specialised cards it carries a `summary` plus a per-medication `text` array rather than a single `text` field. Read-only + stale-while-revalidate.",
  });

export const analyticsRangeQuery = z
  .object({
    type: measurementTypeEnum.describe(
      "The measurement type to read (single metric — no fan-out). Closed enum: an unknown type 422s.",
    ),
    range: z
      .enum(ANALYTICS_RANGES)
      .describe(
        "Trailing window: `7d` / `30d` / `90d` / `1y`. The previous comparable window is the equally-sized span immediately before it.",
      ),
  })
  .meta({ id: "AnalyticsRangeQuery" });

export const analyticsWindowAggregate = z
  .object({
    count: z
      .number()
      .int()
      .describe(
        "Reading count composed across buckets. For step-like totals it is the number of days with a total, for SLEEP_DURATION the number of nights.",
      ),
    min: z.number().nullable().describe("Window minimum; null when empty."),
    max: z.number().nullable().describe("Window maximum; null when empty."),
    mean: z
      .number()
      .nullable()
      .describe(
        "Count-weighted mean across buckets; null when empty. For step-like totals (steps, energy, distance, flights) it is the average daily total, for SLEEP_DURATION the average time asleep per night.",
      ),
    sum: z
      .number()
      .nullable()
      .describe(
        "Cumulative total for cumulative metrics (steps, energy, distance); null when no bucket carries a sum.",
      ),
  })
  .meta({ id: "AnalyticsWindowAggregate" });

export const analyticsRangeResponse = z
  .object({
    range: z
      .enum(ANALYTICS_RANGES)
      .describe("The range that was read (echoes the request)."),
    windowDays: z
      .number()
      .int()
      .describe("Trailing-window length in days for the chosen range."),
    granularity: z
      .string()
      .describe(
        "Rollup granularity the read resolved against (`DAY` / `WEEK` / `MONTH` / `YEAR`), `live` for SLEEP_DURATION (nights are reconstructed from the stage rows), or `none` when there is no data.",
      ),
    current: analyticsWindowAggregate.describe(
      "Aggregate over the current window `[now-N, now)`.",
    ),
    previous: analyticsWindowAggregate.describe(
      "Aggregate over the previous comparable window `[now-2N, now-N)`.",
    ),
    delta: z
      .number()
      .nullable()
      .describe(
        "`current.mean - previous.mean`; null when either window has no data (never a misleading 0).",
      ),
    deltaPct: z
      .number()
      .nullable()
      .describe(
        "`delta / previous.mean` as a fraction (0.03 = +3 %); null when the prior window has no / zero mean (no divide-by-zero). The client shows 'no prior-period data' in that case.",
      ),
    trend: z
      .enum(["up", "down", "flat", "unknown"])
      .describe(
        "v1.48.0 — the direction of `delta`: `unknown` when `delta` is null. Since v1.51.0 `up` and `down` need a change larger than what the metric does from day to day and seven measured days in either window, the rule the timeline's `direction` follows; anything less is `flat`. The dashboard summary's metric card takes its `trend` from this same comparison over `30d` (its `trendWindowDays` is then 30), so the arrow on the card and on the metric page agree.",
      ),
    unit: z
      .string()
      .describe(
        "The unit every number of this answer is in, resolved for the account: BLOOD_GLUCOSE in its glucose unit (`mg/dL` or `mmol/L`), the metric/imperial types (weight, length, distance, temperature, …) in its unit system, everything else in the stored unit. `min`, `max`, `mean`, `sum` and `delta` are converted; `deltaPct` is recomputed from the converted means. Render the values with this unit; never convert them again.",
      ),
  })
  .meta({
    id: "AnalyticsRangeResponse",
    description:
      "Single-metric period-over-period aggregate. Reads the current and previous comparable windows from the rollup tier and composes a count-weighted-mean delta, one source per day. Step-like totals compare average daily totals and SLEEP_DURATION compares average nights, not per-reading means. `count/min/max/mean/sum` are linearly composable across buckets; SD/slope/r² are intentionally excluded (not composable).",
  });

export const insightsPregenerateRequest = z.object({}).meta({
  id: "InsightsPregenerateRequest",
  description:
    "No body fields. The user is taken from the session / Bearer and the locale from the session; the warm covers every assessment for that user.",
});

export const insightsPregenerateResponse = z
  .object({
    queued: z
      .boolean()
      .describe(
        "True when the warm was accepted and enqueued; false when neither AI capability it covers is available, in which case nothing was enqueued.",
      ),
    locale: z
      .string()
      .describe("The locale the assessments are being warmed in."),
    ai: z
      .object({
        briefing: aiCapabilityState,
        statusText: aiCapabilityState,
      })
      .describe(
        "The two capabilities the warm covers. The worker skips the half whose capability is unavailable.",
      ),
  })
  .meta({
    id: "InsightsPregenerateResponse",
    description:
      "Acknowledgement of a full assessment warm for the calling user, or of why none was enqueued. The generation runs out of band; the text lands in the read-only status routes.",
  });

// v1.7.0 — unified dashboard first-paint snapshot. One GET that
// assembles every above-the-fold tile field in a single round-trip.
// Two-phase shape: `tiles` (fast, always present) + `extras` (thick,
// nullable on a rollup-coverage miss). The nested AI / DataSummary
// blocks are typed loosely (`z.record`) to match the comprehensive
// response style above — the strict shapes live in their own Zod
// modules and the iOS client does not consume this web-only route.
export const dataSummaryRecord = z.record(z.string(), z.unknown());

// v1.17.0 — server-authoritative glucose clinical panel. Mirrors
// `GlucoseClinicalMetrics` from `@/lib/analytics/glucose-metrics`: the
// trailing-30-day TIR / GMI / eA1C / CV% headline plus the advanced
// J-index + LBGI/HBGI tier, gated by a `stillLearning` flag so a thin
// spot-data window is never asserted as a clinical AGP. The iOS client
// renders these numbers verbatim and never re-derives them.
export const glucoseClinicalSchema = z
  .object({
    stillLearning: z.boolean(),
    stillLearningReason: z.string().nullable(),
    windowDays: z.number().int(),
    actualSpanDays: z.number(),
    readingCount: z.number().int(),
    meanMgdl: z.number().nullable(),
    distribution: z
      .object({
        tir: z.number(),
        tbrLevel1: z.number(),
        tbrLevel2: z.number(),
        tarLevel1: z.number(),
        tarLevel2: z.number(),
        minutesEquivalent: z.object({
          tir: z.number(),
          tbrLevel1: z.number(),
          tbrLevel2: z.number(),
          tarLevel1: z.number(),
          tarLevel2: z.number(),
        }),
      })
      .nullable(),
    gmi: z.number().nullable(),
    estimatedA1c: z.number().nullable(),
    variability: z
      .object({
        sd: z.number(),
        cv: z.number(),
        unstable: z.boolean(),
      })
      .nullable(),
    advanced: z
      .object({
        jIndex: z.number().nullable(),
        lbgi: z.number(),
        hbgi: z.number(),
      })
      .nullable(),
    isSpotEstimate: z.boolean(),
  })
  .meta({
    id: "GlucoseClinicalMetrics",
    description:
      "Server-authoritative glucose clinical panel over the trailing 30-day window. Figures from sparse spot data are a SPOT-READING ESTIMATE (a % of readings), not a CGM time-in-range AGP; `isSpotEstimate` is derived from reading density (true below ~hourly, false for a continuous CGM stream such as Nightscout) and `stillLearning` gates assertion when the window has too few readings or too short a span. `distribution` carries the Battelino 2019 TIR/TBR/TAR fractions (level-2 nested in level-1) plus minutes-of-a-day equivalents; `gmi` (Bergenstal 2018) + `estimatedA1c` (Nathan 2008 ADAG) derive from the mean; `variability` is SD + CV% with the Monnier 2017 ≥36% instability flag; `advanced` is the disclosure tier — J-index (Wojcicki 1995) + LBGI/HBGI (Kovatchev hypo/hyper risk). All blocks are null when there are no readings; `advanced.jIndex` is null for a single-reading window.",
  });

const tileComparisonTone = z
  .object({
    band: z
      .enum(COMPARISON_BANDS)
      .nullable()
      .describe("Null when there is no mean or no band to judge it against."),
    side: z
      .enum(COMPARISON_SIDES)
      .nullable()
      .describe("Null inside the green band and when `band` is null."),
  })
  .meta({ id: "DashboardTileComparisonTone" });

export const dashboardSnapshotResponse = z
  .object({
    user: z.object({
      username: z.string(),
      timezone: z.string(),
      heightCm: z.number().nullable(),
      dateOfBirth: z.string().nullable(),
      gender: z.enum(["MALE", "FEMALE", "OTHER"]).nullable(),
      glucoseUnit: z.string().nullable(),
      onboardingTourCompleted: z.boolean(),
    }),
    layout: z.record(z.string(), z.unknown()),
    // v1.7.0 — full 27-id widget catalogue (16 server-known + 11
    // iOS-only) so a cold-launch first-paint seeds every tile and the
    // layout round-trips in one key. Additive alongside the web
    // `layout` block, which stays byte-identical.
    layoutCatalogue: z
      .array(
        z.object({
          id: z.string(),
          visible: z.boolean(),
          order: z.number().int(),
        }),
      )
      .describe(
        "Full 27-id widget catalogue (server-known + iOS-only) with per-widget visibility + order. iOS-only ids are appended default-invisible. The web dashboard reads `layout`; this block is the cold-launch seed for the native client.",
      ),
    // v1.7.0 — per-chartable-metric latest reading keyed by iOS
    // `MetricKind` raw value (e.g. `oxygenSaturation`,
    // `heartRateVariability`, `bodyMassIndex`). Derived in-process from
    // the slim summaries slice — no extra DB read.
    metricStates: z
      .record(
        z.string(),
        z.object({
          value: z.number(),
          measuredAt: z.string(),
          unit: z.string(),
        }),
      )
      .describe(
        "Latest reading per chartable metric, keyed by the iOS `MetricKind` raw value (the non-obvious raws: `oxygenSaturation`, `totalBodyWater`, `heartRateVariability`, `bodyMassIndex`, `walkingAsymmetryPercentage`, `walkingDoubleSupportPercentage`, `environmentalAudioExposure`, `headphoneAudioExposure`, `activeEnergyBurned`). Each entry carries `value`, `measuredAt` (ISO8601), and the canonical `unit`. Types the user has never logged are omitted.",
      ),
    // v1.18.6 — server-computed band / target math (audit finding #3),
    // resolved from the user's own profile facts (DOB / gender / height) and
    // their own targets. The dashboard reads these instead of
    // recomputing client-side; always present (every sub-field falls back
    // to a neutral default rather than being omitted).
    targetBands: z
      .object({
        bpTargets: z
          .object({
            sysLow: z.number(),
            sysHigh: z.number(),
            diaLow: z.number(),
            diaHigh: z.number(),
          })
          .nullable()
          .describe(
            "Blood-pressure target numbers: the user's own target (`/api/user/thresholds`) where set, else the age-banded default. Null without a target when there is no date of birth or the record is under 18.",
          ),
        bpSysRange: z
          .object({
            greenMin: z.number(),
            greenMax: z.number(),
            orangeMin: z.number(),
            orangeMax: z.number(),
            unremarkableMin: z
              .number()
              .optional()
              .describe(
                "v1.51 — from here up to `greenMin` a value is unremarkable: draw it without a warning tone. Present on the age default of a record without blood-pressure medication.",
              ),
          })
          .nullable()
          .describe(
            "Systolic traffic-light range, the user's own target winning over the age default. Null without a target when there is no date of birth or the record is under 18.",
          ),
        bpDiaRange: z
          .object({
            greenMin: z.number(),
            greenMax: z.number(),
            orangeMin: z.number(),
            orangeMax: z.number(),
            unremarkableMin: z
              .number()
              .optional()
              .describe(
                "v1.51 — from here up to `greenMin` a value is unremarkable: draw it without a warning tone. Present on the age default of a record without blood-pressure medication.",
              ),
          })
          .nullable()
          .describe(
            "Diastolic traffic-light range, the user's own target winning over the age default. Null without a target when there is no date of birth or the record is under 18.",
          ),
        pulseDisplayRange: z
          .object({
            greenMin: z.number(),
            greenMax: z.number(),
            orangeMin: z.number(),
            orangeMax: z.number(),
            unremarkableMin: z
              .number()
              .optional()
              .describe(
                "v1.51 — from here up to `greenMin` a value is unremarkable: draw it without a warning tone. Absent with the user's own target and on a child's record.",
              ),
          })
          .describe(
            `Resting-pulse display range: the user's own target where set, else the normal range for the age: ${ADULT_RESTING_PULSE.low} to ${ADULT_RESTING_PULSE.high} for adults (AHA), the age table for children. Always present.`,
          ),
        pulseBands: z
          .array(
            z.object({
              min: z.number(),
              max: z.number(),
              color: z.string(),
              opacity: z.number().optional(),
              strokeOpacity: z.number().optional(),
            }),
          )
          .describe(
            "Resting-pulse chart bands, drawn from the same range as `pulseDisplayRange`. Always present.",
          ),
        bodyFatRange: z
          .object({ min: z.number(), max: z.number() })
          .describe(
            "Body-fat target range: the user's own target where set, else the gender-aware default. Always present.",
          ),
        bodyFatBands: z
          .array(
            z.object({
              min: z.number(),
              max: z.number(),
              color: z.string(),
              opacity: z.number().optional(),
              strokeOpacity: z.number().optional(),
            }),
          )
          .describe(
            "Body-fat chart bands, drawn from the same range as `bodyFatRange`. Always present.",
          ),
        weightRange: z
          .object({
            greenMin: z.number(),
            greenMax: z.number(),
            orangeMin: z.number(),
            orangeMax: z.number(),
          })
          .nullable()
          .describe(
            "Weight traffic-light range: the user's own target band when set, else the height-derived WHO band, else null (no height and no target).",
          ),
        weightBands: z
          .array(
            z.object({
              min: z.number(),
              max: z.number(),
              color: z.string(),
              opacity: z.number().optional(),
              strokeOpacity: z.number().optional(),
            }),
          )
          .nullable()
          .describe(
            "Weight chart bands, from the same range. Null when `weightRange` is null.",
          ),
      })
      .describe(
        "Server-computed band / target math resolved from the user's profile facts, so the client reads these numbers instead of recomputing them. Every sub-field is null only when the driving profile fact is missing (no date of birth for blood pressure, no height and no weight target for weight).",
      ),
    tiles: z.object({
      attention: z
        .record(z.string(), z.enum(TILE_ATTENTION_REASONS))
        .optional()
        .describe(
          "v1.50 — per tile widget id (`weight`, `bp`, `pulse`, …), the strongest reason it has something to say today: `range` (latest reading outside the person's target band), `change` (the past week moved clearly: a fit of at least 0.7 adding up to 5 % of the monthly mean), `today` (a reading arrived on the local today). Widgets without one are absent. Readings older than seven days never count.",
        ),
      defaultTiles: z
        .array(z.string())
        .nullable()
        .optional()
        .describe(
          "Server feature `dashboard.default-six-tiles`: the default tile set while the owner has not chosen the tiles, null once they have. Chosen means `layout.tilesCustomized` or any tile switched on or off against the server default; only a stored tile set equal to the default's reads as untouched, and a chosen set is shown whole, however many tiles it holds. At most six widget ids, picked in a fixed order (bp, pulse, sleep, steps, weight, mood, glucose, oxygenSaturation, hrv, respiratoryRate, bodyFat, vo2Max, then the rest) among the tiles switched on with a reading from the last 90 days; an odd count stays as it is. The published `layout` already has every other tile switched off. A settings screen shows these as the switched-on tiles and sends `tilesCustomized: true` with the first tile edit; the server marks any other change to a tile's switch as a choice too, and a save that sends the served tiles back unchanged keeps the account on the default set.",
        ),
      order: z
        .array(z.string())
        .optional()
        .describe(
          'v1.50 — every widget whose tile is switched on, in the order the tile row shows them. Since 1.51 that is the saved order (`widgets[].order`) alone, on every client; nothing moves a tile up (the pin and the ordering by `attention` are gone). Show every one: the web lays them out six to a row on a wide screen, three where six do not fit, two on a phone, with four, five or fewer tiles one row where they fit. There is no "All values" switch. Widgets without data are not removed here; skip them when rendering.',
        ),
      comparison: z
        .record(
          z.string(),
          z.object({
            avg7: tileComparisonTone,
            avg30: tileComparisonTone,
            line: z
              .string()
              .nullable()
              .describe(
                "The tile's deviation line in the response language (`Above target range`, `Below target range`), non-null only while `tiles.attention[id]` is `range`: it names the side of the latest value. Render as served.",
              ),
          }),
        )
        .optional()
        .describe(
          "Server feature `dashboard.tile-comparison-bands`: per tile widget id (`weight`, `bp`, `pulse`), where the tile's 7- and 30-day means sit against the person's target band in `targetBands`: `good` inside the green band, `fair` in the orange wings, `low` beyond them, with `side` naming the crossed edge. `bp` carries the side further from its band (systolic on a tie). `pulse` is judged only when the tile shows the resting heart rate. A widget without a band is absent. Colour the comparison lines from this; never place a value in `targetBands` on the client.",
        ),
      directions: z
        .record(z.string(), trendVerdict)
        .optional()
        .describe(
          "v1.43 — per measurement type, which way a change counts. `weightTrend` stays.",
        ),
      summaries: dataSummaryRecord.describe(
        "Keyed by `MeasurementType`. v1.51 — only types with at least one reading are present; a missing type reads as `count` 0. Earlier servers sent an empty summary for every type.",
      ),
      lastSeenByType: z.record(z.string(), z.unknown()),
      mood: z.object({
        summary: dataSummaryRecord.nullable(),
        entries: z.array(
          z.object({
            date: z.string(),
            score: z.number(),
            samples: z.number().int(),
          }),
        ),
      }),
      // v1.28.x — additive: source-discrepancy annotation for the latest
      // night behind `summaries.SLEEP_DURATION.latest`. Same shape as the
      // per-session `sourceDiscrepancy` on the sleep-night resource.
      sleepSourceDiscrepancy: z
        .object({
          deltaMinutes: z.number().int().nonnegative(),
          sources: z.array(
            z.object({
              source: z.string(),
              deviceType: z.string().nullable(),
              asleepMinutes: z.number().int().nonnegative(),
            }),
          ),
        })
        .nullable()
        .optional()
        .describe(
          "Non-null when two writer buckets reported clearly different asleep totals for the latest night's main session (> 45 min apart and > 20% of the larger total). Observational only — the served summary stays the winning writer's totals; clients may show a discreet 'sources disagree' hint next to the sleep tile's headline. Null when the writers agree or the sleep module is off; optional for older cached snapshots.",
        ),
      hrvMeasure: hrvMeasureSchema,
      weightTrend: z
        .object({
          direction: z
            .enum(["up-good", "up-bad", "hold"])
            .describe(
              "How the weight tile colours a change. `up-good`: a rise is progress (below the target band). `up-bad`: a fall is progress (above the band, and the reading when no target is stored). `hold`: the weight is inside the band, so a flat change is progress and a move either way is neutral, never a setback.",
            ),
          targetPosition: z
            .enum(["below", "inside", "above"])
            .nullable()
            .describe(
              "Where the 7-day average (else the latest reading) sits against the person's own stored weight target. Null when no target is stored or there is no reading.",
            ),
        })
        .optional()
        .describe(
          "Which way a weight change counts as progress, judged against the person's own stored target rather than assuming a fall is good. Render the arrow, 7-day delta and comparison caption from `direction`; do not recompute it. Optional for older cached snapshots; when absent, treat it as `up-bad`.",
        ),
    }),
    extras: z
      .object({
        bpInTargetPct: z.number().nullable(),
        bpInTargetPct7d: z.number().nullable(),
        bpInTargetPct30d: z.number().nullable(),
        bpInTargetPctAllTime: z.number().nullable(),
        bpInTargetPctPriorMonth: z.number().nullable(),
        bpInTargetPctPriorYear: z.number().nullable(),
        bpInTargetCount90: z.number().int().nullable(),
        bpInTargetSpanDays90: z.number().int().nullable(),
        glucoseByContext: dataSummaryRecord,
        glucoseClinical: glucoseClinicalSchema,
      })
      .nullable(),
    // Dashboard hero — today's medication block (fast phase, always
    // present). Projection-backed tally + earliest next-due across
    // active medications.
    medsToday: z
      .object({
        activeCount: z.number().int(),
        scheduledToday: z.number().int(),
        takenToday: z.number().int(),
        skippedToday: z.number().int(),
        scheduledTodayAt: z
          .array(z.string())
          .optional()
          .describe(
            "v1.48.0 — the slot instants (ISO 8601, ascending) of the doses `scheduledToday` counts. Since v1.48.2 that excludes as-needed intakes and the pending doses of a medication paused, or a course ended, earlier in the day. The Today medications fact uses them to tell whether any dose was due yet (at or before now, or a candidate for one of them whose `availableFrom` has passed): before the first, with nothing taken, it names the next dose; otherwise it counts taken against the whole day's `scheduledToday`. Absent on a snapshot cached by an older server.",
          ),
        nextDueAt: z.string().nullable(),
        nextDueOverdue: z
          .boolean()
          .describe(
            "True when the dose at `nextDueAt` is `overdue` by the dose resolver: past its on-time window, before its miss cutoff, nothing recorded on it. The same rule as `currentDose.state` and the medication read's `nextDueOverdue`; a dose inside its on-time window is `due`, not overdue.",
          ),
        nextDueMedicationName: z.string().nullable(),
        nextDueMedicationId: z.string().nullable(),
        dueCandidates: z
          .array(
            z.object({
              medicationId: z.string(),
              medicationName: z.string(),
              dueAt: z.string(),
              overdue: z.boolean(),
              availableFrom: z.string(),
              opensAt: z
                .string()
                .optional()
                .describe(
                  "v1.48.2 — when the dose's own window opens: the start of an explicit per-dose window, else `dueAt`. Absent on a snapshot cached by an older server.",
                ),
            }),
          )
          .optional(),
      })
      .describe(
        "Today's medication block: active-medication count, today-window tally (scheduled / taken / skipped), every active medication's next dose, and legacy scalar fields projected from candidate zero. Since v1.49.0 each candidate comes from the dose resolver, the same one behind the today rows and `complianceDisplay.currentDose`: the medication's earliest open dose (`due` or `overdue`), else its earliest `upcoming` one. `overdue: true` means the resolver's `overdue` state (past the on-time window, before the miss cutoff); `availableFrom` is the resolver's `dueAt`, when the dose turns due. For the state of a dose, read the today rows or `currentDose`. `dueCandidates` is optional so older cached snapshots remain valid. Medication ids let consumers deep-link straight to the relevant card.",
      ),
    // Dashboard hero health score. The additive metadata lets clients suppress
    // false change narratives when eligibility or the algorithm changes.
    healthScore: z
      .object({
        score: z.number().int().min(0).max(100),
        shortLabel: z
          .string()
          .optional()
          .describe(
            `${SCORE_SHORT_LABEL_DESCRIPTION} Set on every read of this route; optional in the shape for snapshots other producers build.`,
          ),
        band: z
          .enum(["green", "yellow", "red"])
          .describe(HEALTH_SCORE_BAND_DESCRIPTION),
        numberBand: z
          .enum(["green", "yellow", "red"])
          .optional()
          .describe(HEALTH_SCORE_NUMBER_BAND_DESCRIPTION),
        delta: z.number().nullable(),
        confidence: derivedConfidence.optional(),
        composition: z
          .array(
            z.enum([
              "BLOOD_PRESSURE",
              "GLYCAEMIA",
              "ACTIVITY",
              "SLEEP",
              "ADIPOSITY",
              "WELLBEING",
              "LIPIDS",
            ]),
          )
          .optional(),
        configured: z
          .boolean()
          .optional()
          .describe(
            "True when the account's own recipe narrows the score's composition below what its defaults would resolve to today. Server-resolved, so a client never interprets a configuration blob: an account that kept every pillar reads false, and so does one whose disabled modules alone narrow the set. The configuration itself is never on this wire. Optional so older cached snapshots without the field stay valid.",
          ),
        scoreBasis: healthScoreBasis
          .optional()
          .describe(
            "What the number rests on. Since v1.38 a score is served from one or two areas of health as well as three, computed identically at each, so this is the only field that tells a narrow score from a broad one — render it beside the number. Optional so older cached snapshots without the field stay valid; the live builder always sets it.",
          ),
        deltaReason: z
          .enum([
            "algorithm_changed",
            "config_changed",
            "composition_changed",
            "first_eligibility_window",
            "below_noise_floor",
            "no_previous_window",
            "no_current_score",
          ])
          .nullable()
          .optional(),
        scoreVersion: z.number().int().positive().optional(),
        bandSetter: z
          .enum([
            "BLOOD_PRESSURE",
            "GLYCAEMIA",
            "ACTIVITY",
            "SLEEP",
            "ADIPOSITY",
            "WELLBEING",
            "LIPIDS",
          ])
          .nullable()
          .optional()
          .describe(HEALTH_SCORE_BAND_SETTER_DESCRIPTION),
        bandSetterBand: z
          .enum(["yellow", "red"])
          .nullable()
          .optional()
          .describe(
            "The `bandSetter` pillar's own band; null without a setter. A sentence about the day uses the worse of this and `band`.",
          ),
        bandSetterLine: z
          .string()
          .nullable()
          .optional()
          .describe(
            "The line naming the `bandSetter` pillar, worded in the response language; null without a setter. Shown under the score wherever the score is shown.",
          ),
        restMode: z
          .object({
            active: z.boolean(),
            since: z.string().nullable(),
            episodeCount: z.number().int(),
          })
          .nullable()
          .optional(),
        pillars: z
          .array(dashboardScorePillar)
          .meta({ example: dashboardScorePillarsExample })
          .optional()
          .describe(
            "1.50 — one slim row per pillar the score considered, in registry order: its own 0–100 score when it counted, else `value` null with the reason worded as the web panel words it. Worded in the response language (`Accept-Language` on a Bearer request when it names a shipped language, else the account's). Observed values and references stay on `/api/analytics`. Optional so older cached snapshots without the field stay valid; the live builder always sets it when a score exists.",
          ),
        // v1.21.2 — the Tension Verdict, locale-agnostic. Fires only
        // when the readiness composite's contributors disagree (>=1
        // strongly favourable AND >=1 strongly unfavourable); suppressed
        // (null) under a clinical red-flag so that path dominates.
        tension: z
          .object({
            band: z.enum(["green", "yellow", "red"]),
            positive: z.array(
              z.enum(["rhr", "hrv", "sleep", "respiratory", "mood"]),
            ),
            negative: z.array(
              z.enum(["rhr", "hrv", "sleep", "respiratory", "mood"]),
            ),
          })
          .nullable()
          .optional()
          .describe(
            "Locale-agnostic tension verdict: present only when the readiness composite's contributors disagree. `positive`/`negative` carry readiness contributor keys the client maps to localised labels. Null on a coherent day or when a clinical red-flag suppresses it. Optional so older cached snapshots without the field stay valid.",
          ),
        // v1.21.2 — return-to-baseline, locale-agnostic. Present only
        // when a salient metric has come back inside the user's own
        // personal range after a prior out-of-band run; at most one.
        returnToBand: z
          .object({
            metricType: measurementTypeEnum,
            daysInside: z.number().int(),
          })
          .nullable()
          .optional()
          .describe(
            "Locale-agnostic return-to-baseline event: present only when a salient metric (resting heart rate, HRV, respiratory rate, or weight) has come back inside the user's own personal range after a genuine prior out-of-band run. At most one, the most salient. `metricType` is the measurement type the client maps to a localised metric name; `daysInside` is how long it has now sat back inside range. Null otherwise. Optional so older cached snapshots without the field stay valid.",
          ),
      })
      .nullable()
      .describe(
        "Derived reference score summary. Since v1.38 it is null only when no pillar is readable at all: one or two areas of health produce a score too, computed identically, with `scoreBasis` saying how broad it is — render that beside the number rather than assuming three areas. Additive metadata names confidence, ordered composition, the worst-pillar band setter, score version, and why a delta was suppressed. Rest Mode annotates but never changes the score.",
      ),
    // v1.27.7 — user-selected hero score rings (max 3), resolved
    // server-side next to the health score. Additive; optional so
    // cached pre-v1.27.7 snapshots stay decodable.
    scoreRings: z
      .array(
        z.object({
          id: z.enum([
            "READINESS",
            "RECOVERY_SCORE",
            "SLEEP_SCORE",
            "MED_COMPLIANCE",
          ]),
          score: z
            .number()
            .int()
            .describe(
              "The rounded 0..100 score. On a READINESS ring that is not `fresh` it is the readiness stored for `asOfDay`, on a SLEEP_SCORE ring that is not `fresh` the score of the night that woke on `asOfDay`, for a 'last {score} on {asOfDay}' line, never shown as today's.",
            ),
          band: z
            .enum(["green", "yellow", "red"])
            .nullable()
            .describe(
              "The server's band; render it as given. Null only on a READINESS or SLEEP_SCORE ring that is not `fresh` (1.50): a band is a statement about today. A RECOVERY_SCORE ring from WHOOP takes WHOOP's own zones since 1.51 (green from 67, yellow 34 to 66, red up to 33); one from another device keeps the colour it has always had.",
            ),
          fresh: z
            .boolean()
            .optional()
            .describe(
              "1.50 READINESS and SLEEP_SCORE, since 1.51 RECOVERY_SCORE too: true when the value describes today (`ReadinessValue.fresh`, `SleepScoreValue.fresh`: the night that ended this morning; `WellnessScoreValue.fresh`, a device's recovery as well as HealthLog's own). False: show an empty ring face, no band, no sentence, at most 'last {score} on {asOfDay}'.",
            ),
          asOfDay: z
            .string()
            .optional()
            .describe(
              "1.50 READINESS and SLEEP_SCORE, since 1.51 RECOVERY_SCORE too: the local day (YYYY-MM-DD) the score belongs to (`ReadinessValue.asOfDay`, `WellnessScoreValue.asOfDay`, or the wake day `SleepScoreValue.night`).",
            ),
          source: z
            .string()
            .optional()
            .describe(
              "1.50, RECOVERY_SCORE only: the `MeasurementSource` of the row the ring shows. `COMPUTED` is HealthLog's own readiness blend stored at 04:45 (the proxy ring): it is left out when a READINESS ring with a band (fresh) is also present, and stays beside a stale READINESS ring, with a band only while it is fresh itself; the proxy ring retires in 1.51. Any other source is the device's own score, named after it (WHOOP Recovery, Oura Readiness, Polar Nightly Recharge).",
            ),
          doses: z
            .object({
              taken: z.number().int(),
              scheduled: z.number().int(),
            })
            .optional()
            .describe(
              "MED_COMPLIANCE only — today's dose tally behind the progress score, for a 'taken/scheduled' ring display (e.g. 1/3). Absent on the derived score rings.",
            ),
          shortLabel: z
            .string()
            .nullable()
            .optional()
            .describe(
              `${SCORE_SHORT_LABEL_DESCRIPTION} Set on every read of this route; null on MED_COMPLIANCE, which is no score.`,
            ),
        }),
      )
      .optional()
      .describe(
        "User-selected hero score rings (max 3, `selectedScoreRings` on the dashboard layout), resolved server-side: READINESS / RECOVERY_SCORE / SLEEP_SCORE via the derived engines (module-gated like `/api/insights/derived`); MED_COMPLIANCE is TODAY's dose progress off the snapshot's medsToday tally — `score` is the rounded 0..100 progress, `doses` carries the taken/scheduled pair, the band is progress semantics (green once every scheduled dose is taken, yellow while doses remain, never red), and the ring is absent when no dose is scheduled today. Only rings with data appear, in selection order — a missing entry means no data or a disabled module, never zero; since 1.50 a RECOVERY_SCORE ring whose `source` is `COMPUTED` is also left out when a fresh READINESS ring (non-null band) is present (the same blend twice), but kept beside a stale one. Clients render what arrives and never recompute.",
      ),
    briefing: z.record(z.string(), z.unknown()).nullable(),
    // v1.21.2 — server-resolved recall + forward-look for the
    // briefing card, rides the snapshot DTO so iOS reads the same
    // already-localised block the web card renders verbatim.
    briefingMemory: z
      .object({
        recall: z.string(),
        forward: z.string(),
      })
      .nullable()
      .optional()
      .describe(
        "The briefing recall + forward-look: `recall` is the prior period's narrative headline, `forward` points ahead to the most salient trend drift (or a calm 'holding steady' line). Both are already-localised prose the client renders verbatim. Null when no prior narrative is on file or no briefing is shown. Optional so older cached snapshots without the field stay valid.",
      ),
    briefingState: z
      .enum(["ready", "preparing", "disabled", "no-provider"])
      .describe(
        "`disabled` whenever the `briefing` AI capability is unavailable for a reason other than a missing provider (then `briefingAi` names it); `no-provider` when no provider can serve it.",
      ),
    briefingUpdatedAt: z.string().nullable(),
    briefingStale: z
      .boolean()
      .describe(
        "True when `briefing` carries the last good (expired-TTL) briefing while a refresh is pending (`preparing`). Render the stale content with its `briefingUpdatedAt` timestamp instead of a blank tile.",
      ),
    briefingAi: aiCapabilityState
      .nullable()
      .optional()
      .describe(
        "The `briefing` AI capability for this record, applied on every read after the cache: while it is unavailable `briefing`, `briefingMemory` and `briefingUpdatedAt` are null, whatever the cache holds. Nullable and optional so older cached bodies stay valid.",
      ),
    generatedAt: z.string(),
  })
  .meta({
    id: "DashboardSnapshotResponse",
    description:
      "Unified above-the-fold dashboard payload. `tiles` always arrives (slim summaries + mood + resolved widget layout); `extras` (BD-in-target + per-context glucose) is null on a rollup-coverage miss so the strip never waits on the slowest read. `briefing` is lifted read-only from the pre-generated insight cache — never generated synchronously — and reports `ready` / `preparing` / `disabled` / `no-provider` via `briefingState` (`no-provider` = stale-or-missing cache with no AI provider configured anywhere, so no warm pass will fill it; stop polling and surface a connect-provider hint). A stale-but-parseable briefing is still delivered with `briefingStale: true`. `layoutCatalogue` (full 27-id widget catalogue) and `metricStates` (latest reading per metric, keyed by iOS `MetricKind` raw value) are additive cold-launch seeds for the native client; both derive in-process from data already fetched, adding no DB round-trip.",
  });

// v1.4.31 — the iOS "cards" adapter over the same alert rule engine the
// web comprehensive surface consumes. Each card is one `HealthAlert`
// re-shaped to the iOS Insight model. Rule output, not model output, so no
// AI or module gate applies.
const insightCard = z
  .object({
    id: z.string().describe("Stable per-card id (e.g. `alert-1`)."),
    title: z.string(),
    summary: z.string().describe("One-line alert message."),
    body: z
      .string()
      .nullable()
      .describe("Longer narrative; null on the current rule-engine cards."),
    severity: z
      .enum(["alert", "caution", "info", "good"])
      .describe(
        "Mapped from the underlying alert level (danger→alert, warning→caution, success→good, else info).",
      ),
    recommendations: z
      .array(
        z.object({
          id: z.string(),
          label: z.string(),
          actionURL: z.string().nullable(),
        }),
      )
      .describe(
        "Suggested follow-ups; empty on the current rule-engine cards.",
      ),
    generatedAt: isoDateTime(),
    provider: z
      .string()
      .describe(
        "Who wrote the card: always `rules`, the threshold engine. It used to echo the account's AI provider although no model wrote any card.",
      ),
  })
  .meta({
    id: "InsightCard",
    description:
      "One iOS insight card, re-shaped from a server-side HealthAlert. Deterministic rule-engine output — no LLM call on this path.",
  });

export const insightsCardsResponse = z
  .array(insightCard)
  .meta({ id: "InsightsCardsResponse" });

// v1.28.50 — ECG recording surface. The device's own AFib verdict, verbatim.
// Only three RhythmClassification values occur for an ECG strip; the field is
// nullable when the source omitted a classification.
const ecgClassification = z
  .enum(["IRREGULAR", "NOT_DETECTED", "INCONCLUSIVE"])
  .nullable()
  .describe(
    "The RECORDING DEVICE's own rhythm classification, surfaced verbatim: IRREGULAR (device flagged possible atrial fibrillation), NOT_DETECTED (algorithm ran, nothing flagged), INCONCLUSIVE (poor signal / out-of-range HR). Null when the source reported none. HealthLog never re-classifies an ECG — this is the device's certified on-device result, not a HealthLog verdict.",
  );

const ecgRecordingListItem = z
  .object({
    id: z.string().describe("Recording id (cuid)."),
    recordedAt: isoDateTime().describe(
      "On-device recording time (the display timestamp).",
    ),
    durationSeconds: z
      .number()
      .nullable()
      .describe(
        "`sampleCount / samplingFrequency` in seconds; null when the source omitted the sampling frequency.",
      ),
    samplingFrequency: z
      .number()
      .int()
      .describe(
        "Signal sampling rate in Hz (Withings ScanWatch = 300); 0 when the source omitted it.",
      ),
    sampleCount: z
      .number()
      .int()
      .describe("Number of samples in the (encrypted) waveform array."),
    averageHeartRate: z
      .number()
      .int()
      .nullable()
      .describe(
        "Source-reported average heart rate (BPM) for the strip, when present.",
      ),
    lead: z
      .string()
      .nullable()
      .describe(
        "Recording lead label when the source reports it; null for the single-lead ScanWatch (Lead I).",
      ),
    classification: ecgClassification,
    source: z
      .string()
      .describe("Measurement source that wrote the recording (e.g. WITHINGS)."),
    hasWaveform: z
      .boolean()
      .describe(
        "True when a waveform is stored (`sampleCount > 0`); false for a verdict-only fallback event with no signal to fetch.",
      ),
  })
  .meta({ id: "EcgRecordingListItem" });

export const ecgListResponse = z
  .object({
    recordings: z
      .array(ecgRecordingListItem)
      .describe("The user's ECG recordings, newest first (capped at 200)."),
    hasRecordings: z
      .boolean()
      .describe(
        "False for an account with no recordings — the client un-mounts the whole ECG surface (data-availability floor).",
      ),
  })
  .meta({
    id: "EcgListResponse",
    description:
      "Metadata-only ECG recording list. Never carries the waveform — the per-recording strip is fetched on demand from GET /api/insights/ecg/{id}. Read-only; no LLM call. Reflects only the device's own classification, never a HealthLog interpretation.",
  });

export const insightsPresenceResponse = z
  .object({
    metrics: z
      .record(z.string(), z.object({ count: z.number().int() }))
      .describe(
        "Keyed by `MeasurementType`: the reading count of every type with at least one reading, after the record's module switches. The same counts `GET /api/analytics?slice=summaries` reports.",
      ),
    hasMood: z
      .boolean()
      .describe(
        "A mood entry in the last 90 days. False while the mood module is off.",
      ),
    hasMedication: z
      .boolean()
      .describe(
        "An active medication with a schedule whose intake is tracked. False while the medications module is off.",
      ),
    hasWorkouts: z
      .boolean()
      .describe(
        "At least one workout. False while the workouts module is off.",
      ),
    hasEcgRecordings: z.boolean().describe("At least one ECG recording."),
    hasDeviceRecovery: z
      .boolean()
      .describe(
        "At least one recovery score a device wrote (WHOOP, Oura, Polar); the readiness HealthLog computes does not count. False while the recovery module is off.",
      ),
    hasPreventiveCare: z
      .boolean()
      .describe(
        "An enabled preventive-care reminder, or a planned visit within the next 14 days.",
      ),
    records: z
      .object({
        labs: z.boolean(),
        imaging: z.boolean(),
        medications: z.boolean(),
        allergies: z.boolean(),
        illness: z.boolean(),
        symptoms: z.boolean(),
        customMetrics: z.boolean(),
        seizures: z.boolean(),
        visits: z.boolean(),
        visitQuestions: z.boolean(),
        surgeries: z.boolean(),
        immunizations: z.boolean(),
        familyHistory: z.boolean(),
        cycle: z.boolean(),
        mood: z.boolean(),
      })
      .optional()
      .describe(
        "Only with `?detail=1`. Whether each record section holds an entry (lab results, imaging exams, medications, allergies, illness episodes, logged symptoms, entries of own metrics, seizures, visits, open questions for a planned visit, completed procedures, vaccinations, family history, cycle days, mood entries of any age). The report picker offers a section only with one.",
      ),
    scores: z
      .object({
        READINESS: z.boolean(),
        SLEEP_SCORE: z.boolean(),
        HEALTH_SCORE: z.boolean(),
        STRESS_SCORE: z.boolean(),
        STRAIN_SCORE: z.boolean(),
      })
      .optional()
      .describe(
        "Only with `?detail=1`. Whether each HealthLog score has ever had a value. A score page whose 30-day window is empty leaves for Insights only when this is false; otherwise it shows the empty day.",
      ),
    hrvMeasure: hrvMeasureSchema,
  })
  .meta({
    id: "InsightsPresence",
    description:
      "Which Insights pages have something to show for the record: what the tab strip gates its pills on. Counts and flags only, no values.",
  });

export const insightsPresenceQuery = z
  .object({
    detail: z
      .literal("1")
      .optional()
      .describe(
        "`1` adds `records` and `scores`, which only the report picker and the score pages read.",
      ),
  })
  .meta({ id: "InsightsPresenceQuery" });

export const ecgDetailQuery = z
  .object({
    full: z
      .literal("1")
      .optional()
      .describe(
        "`1` returns the RAW, un-decimated sample array (the true-calibration 25 mm/s · 10 mm/mV zoom view). Omitted returns the min/max-decimated ~2500-point fit-to-width overview (`decimated: true`).",
      ),
  })
  .meta({ id: "EcgDetailQuery" });

export const ecgDetailResponse = z
  .object({
    recordedAt: isoDateTime().describe(
      "On-device recording time (the display timestamp).",
    ),
    durationSeconds: z
      .number()
      .nullable()
      .describe(
        "Strip duration in seconds; null when the sampling frequency was 0.",
      ),
    samplingFrequency: z
      .number()
      .int()
      .describe("Signal sampling rate in Hz (300 for a ScanWatch)."),
    averageHeartRate: z
      .number()
      .int()
      .nullable()
      .describe(
        "Source-reported average heart rate (BPM) for the strip, when present.",
      ),
    lead: z
      .string()
      .nullable()
      .describe(
        "Recording lead label when reported; null for the single-lead ScanWatch (Lead I).",
      ),
    classification: ecgClassification,
    source: z.string().describe("Measurement source that wrote the recording."),
    samples: z
      .array(z.number())
      .describe(
        "Micro-volt waveform samples. Min/max-decimated to ~2500 points by default so R-wave peaks survive the fit-to-width compression; the raw array when `?full=1`. The x-position of each sample is implied by its index (an overview trace, not a calibrated-time axis) unless `decimated` is false.",
      ),
    decimated: z
      .boolean()
      .describe(
        "True when `samples` was min/max-decimated for display; false when the raw array is returned (`?full=1`, or a strip already at or below the display budget).",
      ),
  })
  .meta({
    id: "EcgDetailResponse",
    description:
      "One ECG recording's decrypted waveform plus metadata and the DEVICE's verbatim classification. Ownership is narrowed in the query where — a foreign / unknown id 404s. The waveform is AES-256-GCM at rest, decrypted through the fail-closed codec. HealthLog does not interpret the trace, measure intervals, annotate beats, or emit a verdict of its own. no-store.",
  });

// The live ECG ingest. One recording per request: a 30 s Apple Watch strip at
// 512 Hz is ~15 360 samples, so a batch of them is not a shape anyone wants on
// the wire. `userId` is never a body field — it comes from the session.
export const ecgIngestRequest = z
  .object({
    externalRecordingId: z
      .string()
      .min(1)
      .max(120)
      .describe(
        "The recording's stable id AS THE CLIENT KNOWS IT — for an Apple Health client, the `HKSample.uuid`. It is the source's own identity, not a content hash: re-posting the same id overwrites that recording in place. It does not have to agree with the id the `export.zip` importer derives for the same strip; the server reconciles the two doors itself (see `status: duplicate`).",
      ),
    recordedAt: isoDateTime().describe(
      "When the strip was recorded on-device, with offset. Part of the recording's identity — see `status: duplicate`.",
    ),
    samplingFrequency: z
      .number()
      .min(1)
      .max(10_000)
      .describe(
        "Signal sampling rate in Hz (an Apple Watch ECG is 512). A fractional value is accepted and rounded to the nearest whole hertz before it is stored. Part of the recording's identity, and the divisor for the server-derived `durationSeconds`.",
      ),
    samples: z
      .array(z.number().int().min(-1_000_000).max(1_000_000))
      .min(1)
      .max(32_768)
      .describe(
        "The waveform as INTEGER MICRO-VOLTS, in recording order — the same unit the `export.zip` CSV parser produces, so convert from HealthKit's Volts before sending. Capped at 32 768 samples (a clean factor of two above a 30 s / 512 Hz strip). Stored AES-256-GCM encrypted; never persisted as plaintext.",
      ),
    lead: z
      .string()
      .min(1)
      .max(40)
      .nullable()
      .optional()
      .describe("Recording lead label when the device reports one (e.g. `I`)."),
    averageHeartRate: z
      .number()
      .min(1)
      .max(300)
      .nullable()
      .optional()
      .describe(
        "The device's average heart rate (BPM) for the strip. HealthKit reports it with a fraction; it is accepted as sent and rounded to whole beats per minute before it is stored.",
      ),
    classification: ecgClassification
      .optional()
      .describe(
        "The RECORDING DEVICE's own verdict, stored verbatim. Only the three ECG values are accepted here. `RhythmClassification` in the database has six members because walking-steadiness and neutral event verdicts share it, and those appear on GET /api/insights/rhythm-events — a decoder generated from this schema must NOT be reused there. HealthLog never reads the waveform to produce or revise a verdict.",
      ),
    source: z
      .enum(["APPLE_HEALTH"])
      .describe(
        "The client's own source. `APPLE_HEALTH` only: `WITHINGS` rows are minted by the OAuth sync and `COMPUTED` ones by the server, so neither is client-assertable — the same posture POST /api/measurements/batch takes.",
      ),
  })
  .meta({
    id: "EcgIngestRequest",
    description:
      "One Apple Watch ECG recording. Unknown keys are REJECTED with a 422 naming them rather than silently dropped, because every field here is load-bearing metadata for a stored recording. `sampleCount` and `durationSeconds` are derived server-side and must not be sent.",
  });

export const ecgIngestResponse = z
  .object({
    id: z
      .string()
      .describe(
        "The recording row's id (cuid): the written one, or on a `duplicate` the row that already holds the recording.",
      ),
    status: z
      .enum(["inserted", "updated", "duplicate"])
      .describe(
        "What the write did. `inserted` — a new recording landed (HTTP 201). `updated` — this `externalRecordingId` was already stored and the row was overwritten in place (HTTP 200); a retry is safe and creates nothing. `duplicate` — this exact recording is already stored under a DIFFERENT id, i.e. it arrived earlier through the `export.zip` importer (HTTP 200); nothing was written and `id` names the row that already holds it. A recording is the same recording when `(source, recordedAt, samplingFrequency)` match, which is enforced by a unique index rather than by convention. From v1.48.2 to v1.48.x `duplicate` was also the answer for an `APPLE_HEALTH` recording deleted through `DELETE /api/insights/ecg/by-external-ids`; since v1.49.0 such a re-post is written again (`inserted`), because only the phone can delete a recording, and a recording it reported deleted that comes back is back in Apple Health. All three statuses mean the client may advance its cursor.",
      ),
    recordedAt: isoDateTime().describe(
      "The `recordedAt` that was submitted, echoed back.",
    ),
    sampleCount: z
      .number()
      .int()
      .describe("Server-derived: the number of samples received."),
    durationSeconds: z
      .number()
      .nullable()
      .describe("Server-derived: `sampleCount / samplingFrequency`."),
  })
  .meta({
    id: "EcgIngestResponse",
    description:
      "The outcome of one ECG ingest. Reported honestly rather than optimistically — a re-post never claims to have inserted.",
  });

// v1.10.0 — device-flagged event timeline (rhythm-events, WX-B). Deliberately
// a SEPARATE enum from `ecgClassification` above: an EVENT row's
// `rhythmClassification` carries the FULL RhythmClassification set (the
// three ECG verdicts + the two walking-steadiness severities + the neutral
// "event occurred" verdict), not just the three ECG-only values. Reusing
// `ecgClassification` here would silently drop LOW / VERY_LOW / FIRED for
// any client that generates its type from this schema.
const rhythmEventType = z
  .enum([
    "IRREGULAR_RHYTHM_NOTIFICATION",
    "HIGH_HEART_RATE_EVENT",
    "LOW_HEART_RATE_EVENT",
    "WALKING_STEADINESS_EVENT",
    "BREATHING_DISTURBANCE_EVENT",
    "HYPERTENSION_EVENT",
    "LOW_CARDIO_FITNESS_EVENT",
  ])
  .describe(
    "The HealthKit category the device flagged. IRREGULAR_RHYTHM_NOTIFICATION (`HKCategoryTypeIdentifierIrregularHeartRhythmEvent` + ScanWatch AFib screening), HIGH_HEART_RATE_EVENT / LOW_HEART_RATE_EVENT (a sustained heart rate above / below the user's configured threshold while apparently inactive), WALKING_STEADINESS_EVENT (`HKCategoryTypeIdentifierAppleWalkingSteadinessEvent`; the severity rides in `classification`), BREATHING_DISTURBANCE_EVENT (`HKCategoryTypeIdentifierSleepApneaEvent` + `AppleSleepingBreathingDisturbances`, an elevated breathing-disturbance / possible sleep-apnea screening signal), HYPERTENSION_EVENT (`HKCategoryTypeIdentifierHypertensionEvent`, iOS 26: the watch flagged signs of possible hypertension over a 30-day window; a notification, not a blood-pressure reading), LOW_CARDIO_FITNESS_EVENT (`HKCategoryTypeIdentifierLowCardioFitnessEvent`, since v1.48.2: the phone flagged a VO2 max below the low-fitness threshold for the person's age and sex). Decode unknown values leniently: the set grows.",
  );

const rhythmEventClassification = z
  .enum([
    "IRREGULAR",
    "NOT_DETECTED",
    "INCONCLUSIVE",
    "LOW",
    "VERY_LOW",
    "FIRED",
    "LOW_FITNESS",
  ])
  .nullable()
  .describe(
    "The RECORDING DEVICE's own verdict, surfaced verbatim. IRREGULAR / NOT_DETECTED / INCONCLUSIVE are the ECG-style rhythm verdicts (device flagged a possible irregular rhythm / algorithm ran and found nothing / signal too poor to classify) and occur on an `IRREGULAR_RHYTHM_NOTIFICATION` row. LOW / VERY_LOW are walking-steadiness severities and occur on a `WALKING_STEADINESS_EVENT` row. FIRED is the neutral \"event occurred\" verdict with no severity gradient, and occurs on a `HIGH_HEART_RATE_EVENT` / `LOW_HEART_RATE_EVENT` / `BREATHING_DISTURBANCE_EVENT` / `HYPERTENSION_EVENT` row. LOW_FITNESS (since v1.48.2) is the one verdict of a `LOW_CARDIO_FITNESS_EVENT` row. Null when the source reported none. HealthLog never re-classifies — this is the device's certified on-device result. Distinct from `EcgRecordingListItem.classification` / `EcgDetailResponse.classification` above, which are scoped to the three ECG-only values.",
  );

const rhythmEventListItem = z
  .object({
    id: z.string().describe("Measurement row id (cuid)."),
    type: rhythmEventType,
    classification: rhythmEventClassification,
    occurredAt: isoDateTime().describe(
      "Device-reported event time (`measuredAt`).",
    ),
    source: measurementSourceEnum,
    deviceType: z
      .string()
      .nullable()
      .describe(
        "Device class that reported the event (`watch | band | ring | phone | scale | other | unknown`); null when the source omitted it (treated as `unknown`).",
      ),
  })
  .meta({ id: "RhythmEventListItem" });

export const rhythmEventsResponse = z
  .object({
    events: z
      .array(rhythmEventListItem)
      .describe(
        "The user's device-flagged events, newest first (capped at 200).",
      ),
    hasEvents: z
      .boolean()
      .describe(
        "False for an account with no event rows — the client un-mounts the whole surface (data-availability floor).",
      ),
    card: z
      .object({
        days: z
          .number()
          .int()
          .describe("How many days after it happened a notice counts as new."),
        eventIds: z
          .array(z.string())
          .describe(
            "The ids from `events` a notice card shows, newest first: those of the last `days` days that the caller has not put away. Empty means no card.",
          ),
        putAwayId: z
          .string()
          .nullable()
          .describe(
            "Send it as `dismiss` to `PATCH /api/auth/me/dismissed-hints` to put the card away on every device. It covers exactly the notices in `eventIds`; one that reaches the server later brings the card back. Null without a card.",
          ),
      })
      .describe(
        "What a notice card shows, resolved on the server (since v1.51). `events` stays the whole history.",
      ),
  })
  .meta({
    id: "RhythmEventsResponse",
    description:
      "Timeline of device-flagged EVENT rows (irregular-rhythm / high-HR / low-HR / walking-steadiness / breathing-disturbance) the user's wearable (Apple Watch / Withings ScanWatch) already produced and synced. AWARENESS / SCREENING of the DEVICE's own decision — HealthLog stores and reflects the classification result verbatim, never a raw waveform, and never re-classifies. Read-only; no LLM call.",
  });

// ── The analytics envelope (`GET /api/analytics`) ─────────────────────
//
// The oldest composite read in the application, and it was never in the
// registry: `openapi:check` compares the registry against the YAML and never
// the ROUTE TREE against the registry, so a route registered nowhere drifted
// with nothing going red.
//
// Two response shapes behind one path. `?slice=summaries` answers the slim
// slice (per-type summaries only, resolved from two SQL passes); every other
// request — including a `slice` value the route does not recognise — answers
// the thick default. They share `summaries` / `lastSeenByType` /
// `sleepSourceDiscrepancy` and agree on nothing else, so both are described
// rather than merged into an all-optional shape that would describe neither.

export const trendSlope = z
  .object({
    slope: z.number().describe("Least-squares slope in units per day."),
    direction: z.enum(["up", "down", "stable"]),
    confidence: z.number().describe("R² of the fit, 0..1."),
  })
  .meta({ id: "TrendSlope" });

export const dataSummary = z
  .object({
    count: z.number().int(),
    latest: z.number().nullable(),
    min: z.number().nullable(),
    max: z.number().nullable(),
    mean: z.number().nullable(),
    median: z
      .number()
      .nullable()
      .describe(
        "50th percentile over the trailing 90 days on this route (the SQL path fixes that window). Linear-interpolated midpoint. Null on an empty series.",
      ),
    avg7: z.number().nullable(),
    avg30: z.number().nullable(),
    slope7: trendSlope.nullable(),
    slope30: trendSlope
      .nullable()
      .describe(
        "Regression over the trailing window, anchored on NOW rather than on the newest reading — a series that stopped weeks ago reports null rather than a stale slope. Null as well (for `slope7` too) when the window's readings fall on fewer than 3 calendar days (UTC) or span less than half the window.",
      ),
    avg30LastMonth: z
      .number()
      .nullable()
      .optional()
      .describe(
        "Mean over the 30 days ending 30 days ago — the prior period a tile's delta caption compares against.",
      ),
    avg30LastYear: z
      .number()
      .nullable()
      .optional()
      .describe(
        "Mean over the 30 days ending 365 days ago. Populated only for types whose WEEK/MONTH/YEAR rollup tier carries the year-ago window.",
      ),
  })
  .meta({
    id: "DataSummary",
    description:
      "Per-measurement-type summary. Every statistic is null on an empty series rather than 0, so a client never charts a zero it was never given. `anomalyCount` and `slope90` were computed here historically and left this wire in v1.37.19 — they are not fields of this shape.",
  });

/**
 * A summary the overview computes in-process. The same statistics as the
 * analytics summary, plus the count of readings the outlier rule flags, which
 * only the in-process path can produce. Declared here rather than derived from
 * either `DataSummary` copy so its trend component cannot collide with theirs.
 */
const comprehensiveTrend = z.object({
  slope: z.number().describe("Least-squares slope in units per day."),
  direction: z.enum(["up", "down", "stable"]),
  confidence: z.number().describe("R² of the fit, 0..1."),
});

const comprehensiveSummary = z
  .object({
    count: z.number().int(),
    latest: z.number().nullable(),
    min: z.number().nullable(),
    max: z.number().nullable(),
    mean: z.number().nullable(),
    median: z.number().nullable(),
    avg7: z.number().nullable(),
    avg30: z.number().nullable(),
    slope7: comprehensiveTrend.nullable(),
    slope30: comprehensiveTrend.nullable(),
    anomalyCount: z
      .number()
      .int()
      .nonnegative()
      .describe("Readings in the series the outlier rule flags."),
    avg30LastMonth: z.number().nullable().optional(),
    avg30LastYear: z.number().nullable().optional(),
  })
  .meta({ id: "ComprehensiveMetricSummary" });

const correlationStat = z
  .object({
    r: z.number(),
    strength: z
      .enum(["stark", "moderat", "schwach", "keine"])
      .describe(
        "Strength bucket. The tokens are GERMAN on the wire; treat them as opaque identifiers and localise client-side.",
      ),
    n: z.number().int(),
  })
  .meta({
    id: "CorrelationStat",
    description:
      "A significant Pearson correlation (n >= 20, p < 0.05). The field holding it is null when the pairing is not significant.",
  });

const classification = z.object({
  category: z.string(),
  color: z.string().describe("A CSS colour token for the web client."),
  severity: z.enum(["normal", "elevated", "warning", "danger"]),
});

export const insightsComprehensiveResponse = z
  .object({
    summaries: z
      .record(z.string(), comprehensiveSummary)
      .describe(
        "Keyed by `MeasurementType`. Only types with readings in the last 90 days are present.",
      ),
    bmi: z.number().nullable(),
    bmiClassification: classification.nullable(),
    bpClassification: classification.nullable(),
    bpPctInTarget: z
      .number()
      .nullable()
      .describe(
        "Share of blood-pressure readings inside the target band, 0-100.",
      ),
    bpTargets: z
      .object({
        sysLow: z.number(),
        sysHigh: z.number(),
        diaLow: z.number(),
        diaHigh: z.number(),
      })
      .nullable()
      .describe(
        "Age-banded targets; null without a date of birth and, without an own target, under 18.",
      ),
    weightBpCorrelation: correlationStat.nullable(),
    scatterData: z
      .array(z.object({ weight: z.number(), sysBP: z.number() }))
      .describe("Weight against systolic pressure, paired by day."),
    bpMedicationCorrelation: correlationStat
      .extend({ medicationCount: z.number().int() })
      .nullable(),
    bpMedicationScatterData: z.array(
      z.object({ continuityPct: z.number(), sysBP: z.number() }),
    ),
    moodSummary: comprehensiveSummary.nullable(),
    moodBpCorrelation: correlationStat.nullable(),
    moodBpScatterData: z.array(
      z.object({ mood: z.number(), sysBP: z.number() }),
    ),
    moodWeightCorrelation: correlationStat.nullable(),
    moodWeightScatterData: z.array(
      z.object({ mood: z.number(), weight: z.number() }),
    ),
    moodPulseCorrelation: correlationStat.nullable(),
    moodPulseScatterData: z.array(
      z.object({ mood: z.number(), pulse: z.number() }),
    ),
    medications: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          dose: z.string(),
          category: z.string(),
          categoryLabel: z
            .string()
            .nullable()
            .describe(
              "The label of a custom category; null for a built-in one.",
            ),
          compliance7: z
            .number()
            .describe(
              "Percent, 0-100. When `taken7 + missed7` is 0 there is no dose to score and this is not adherence: show an empty state, not the number.",
            ),
          compliance30: z
            .number()
            .describe(
              "Percent, 0-100. When `expected30` is 0 there is no dose to score and this is not adherence: show an empty state, not the number.",
            ),
          streak: z
            .number()
            .int()
            .describe(
              "Days in a row with every expected dose taken or skipped. Starts on a day with an answered dose, so it is 0 before the first one.",
            ),
          taken7: z.number().int(),
          skipped7: z.number().int(),
          missed7: z.number().int(),
          expected30: z
            .number()
            .int()
            .describe(
              "Since v1.49.0: the doses the 30-day rate counts, `taken30` + `missed30`.",
            ),
          taken30: z
            .number()
            .int()
            .describe("Since v1.51.0: doses taken in the 30-day window."),
          skipped30: z
            .number()
            .int()
            .describe(
              "Since v1.51.0: doses skipped in the 30-day window, outside the rate.",
            ),
          missed30: z
            .number()
            .int()
            .describe("Since v1.51.0: doses missed in the 30-day window."),
        }),
      )
      .describe("Cadence-aware compliance per active medication."),
    alerts: z.array(
      z.object({
        level: z.enum(["success", "info", "warning", "danger"]),
        title: z.string(),
        message: z.string(),
      }),
    ),
    hasProvider: z
      .boolean()
      .describe(
        "Whether a configured AI provider exists for the record: provider presence and nothing else. False never means the operator switched AI off or consent is missing; `ai` says that.",
      ),
    dataSpanDays: z.number().int().nonnegative(),
    totalMeasurements: z.number().int().nonnegative(),
    hasRecords: z
      .boolean()
      .describe(
        "Whether the record holds any entry at all, whenever it was recorded. False only while nothing has ever been recorded; `totalMeasurements` counts 90 days.",
      ),
    revalidating: z
      .boolean()
      .describe(
        "True when the body is served from last-good cache (stale-while-revalidate) while a fresh aggregation runs in the background. The client keeps polling on `revalidating` (bounded) so the open page converges on the fresh body.",
      ),
    ai: z
      .object({
        briefing: aiCapabilityState,
        statusText: aiCapabilityState,
      })
      .describe(
        "Whether the AI parts that decorate the overview can be shown: the daily briefing and the per-metric status notes. Resolved per request, never cached with the body. The overview itself is computed data and loads whatever these say.",
      ),
  })
  .meta({
    id: "InsightsComprehensiveResponse",
    description:
      "The Insights overview's computed read. No provider is called on this path; every figure is computed from the record. The model-written briefing is not part of it; it is read from `GET /api/insights/generate`.",
  });

const lastSeenSlot = z
  .object({
    lastSeenAt: isoDateTime(),
    daysAgo: z
      .number()
      .int()
      .describe(
        "Whole days since `lastSeenAt`, re-derived per request rather than served from the cache, so the staleness caption stays correct across a day boundary.",
      ),
  })
  .nullable();

const sleepSourceDiscrepancy = z
  .object({
    deltaMinutes: z.number().int().nonnegative(),
    sources: z.array(
      z.object({
        source: z.string(),
        deviceType: z.string().nullable(),
        asleepMinutes: z.number().int().nonnegative(),
      }),
    ),
  })
  .nullable()
  .describe(
    "Non-null when two writer buckets reported clearly different asleep totals for the night behind `summaries.SLEEP_DURATION.latest`. Observational only — the served summary stays the winning writer's totals.",
  );

export const analyticsSummariesSliceResponse = z
  .object({
    summaries: z
      .record(z.string(), dataSummary)
      .describe("Keyed by MeasurementType. Types with no data are omitted."),
    bmi: z
      .null()
      .describe(
        "Always null on this slice — BMI is derived on the default slice from `summaries.WEIGHT.latest` and the profile height. The key is present so the two slices decode into one type.",
      ),
    lastSeenByType: z.record(z.string(), lastSeenSlot),
    sleepSourceDiscrepancy,
    recoveryEmpty: recoveryEmptySchema,
    hrvMeasure: hrvMeasureSchema,
  })
  .meta({
    id: "AnalyticsSummariesSlice",
    description:
      "The slim `?slice=summaries` answer: the per-type summaries the dashboard tile strip needs, resolved from two SQL passes over the rollup tier instead of the default slice's thirty-query chain. Drops correlations, the health score, the BP-in-target block, per-context glucose and the sleep-stage breakdown.",
  });

const analyticsCorrelationOk = z.object({
  kind: z.string().describe("Hypothesis identity."),
  status: z.literal("ok"),
  statistic: z
    .number()
    .describe(
      "Pearson r for the BP-compliance and mood-pulse hypotheses; eta-squared for the weight-weekday one.",
    ),
  n: z.number().int(),
  pValue: z.number().describe("Two-sided. Below 0.05 to surface at all."),
  confidenceBand: z.unknown().describe("95 % confidence band for the UI chip."),
  interpretation: z
    .string()
    .describe(
      "One already-localised conservative sentence, rendered verbatim. Never claims causation. Localised per reader, which is why the cached envelope is keyed by locale.",
    ),
  points: z.array(z.object({ x: z.number(), y: z.number() })),
  xLabel: z.string(),
  yLabel: z.string(),
  patternId: z.string().optional(),
  canonicalKey: z.string().optional(),
  dismissed: z.boolean().optional(),
});

const analyticsCorrelationInsufficient = z.object({
  kind: z.string(),
  status: z.literal("insufficient"),
  n: z.number().int().describe("What was counted, even below the threshold."),
  reason: z.enum(["too_few_pairs", "not_significant", "no_variance"]),
  points: z
    .array(z.object({ x: z.number(), y: z.number() }))
    .describe("Preview points the empty state can hint progress with."),
});

const analyticsCorrelation = z
  .union([analyticsCorrelationOk, analyticsCorrelationInsufficient])
  .describe(
    "Discriminated on `status`. The `ok` arm carries the statistic and its narration; the `insufficient` arm carries neither and says why. The pattern fields (`patternId` / `canonicalKey` / `dismissed`) ride the `ok` arm only, and only once the hypothesis has been persisted.",
  );

const healthScoreDerivedInsufficient = z.object({
  status: z.literal("insufficient"),
  coverage: derivedCoverage,
  provenance: derivedProvenance,
  reason: z
    .string()
    .describe(
      "Why no score exists. `no_usable_data` — not one selected pillar has enough recent data to grade. Since v1.38 this is the only value the composite produces; the former `three_domains_required` / `measured_physiological_domain_required` refusals are gone, because a narrow set now scores and labels itself.",
    ),
});

const healthScoreComposite = z
  .union([
    z.object({
      status: z.literal("ok"),
      value: z.object({
        score: z.number(),
        band: z
          .enum(["green", "yellow", "red"])
          .describe(HEALTH_SCORE_BAND_DESCRIPTION),
        numberBand: z
          .enum(["green", "yellow", "red"])
          .optional()
          .describe(HEALTH_SCORE_NUMBER_BAND_DESCRIPTION),
        bandSetter: z
          .string()
          .nullable()
          .describe(HEALTH_SCORE_BAND_SETTER_DESCRIPTION),
        composition: z
          .array(z.string())
          .describe(
            "Registry-ordered eligible pillar ids. Part of the number's identity: two scores with different compositions are not comparable.",
          ),
        configured: z
          .boolean()
          .describe(
            "True when the account's own recipe narrows the composition below what its defaults would resolve to today. The configuration blob itself is never on this wire.",
          ),
        scoreBasis: healthScoreBasis
          .optional()
          .describe(
            "What the number rests on — how many distinct areas of health were counted against how many the method recommends, and whether any of them was a physiological measurement. Optional so a composite cached before v1.38 stays valid; the live scorer always sets it.",
          ),
        weights: healthScoreWeights.optional(),
        noiseFloor: z.number(),
        scoreVersion: z.number().int(),
      }),
      coverage: derivedCoverage,
      confidence: derivedConfidence,
      provenance: derivedProvenance,
    }),
    healthScoreDerivedInsufficient,
  ])
  .describe(
    "Discriminated on `status`. The `insufficient` arm carries NO `value` and NO `confidence` key at all — they are absent, not null — which is how a composite reads when NO pillar has usable data. Since v1.38 that is the only case: one or two eligible areas of health produce a score too, labelled by `value.scoreBasis`.",
  );

const healthScorePillar = z.object({
  id: z.string().describe("Pillar id."),
  domain: z
    .enum(["cardiometabolic", "activity", "sleep", "adiposity", "wellbeing"])
    .describe(
      "Which area the pillar speaks to. Three of the seven pillars share `cardiometabolic`, so four selected pillars can still be one area — which is why `scoreBasis.domains` is served resolved and must not be counted out of `composition`.",
    ),
  result: z
    .union([
      z.object({
        status: z.literal("ok"),
        value: z.object({
          score: z.number(),
          band: z
            .enum(["green", "yellow", "red"])
            .optional()
            .describe(
              "1.50 (feature `insights.score-origin`) — the pillar's own band, resolved on the server from its score by the rule every HealthLog score follows (green from 70, yellow from 50; a pillar score is higher-better). Draw the pillar from this, never from thresholds of your own. Optional so a payload from an older server stays valid; this server sets it on every scored pillar.",
            ),
          observed: z.object({
            value: z.number(),
            unit: z.string(),
            label: z
              .string()
              .describe("Complete display value, paired values included."),
            asOf: z.string(),
            sources: z.array(z.string()),
          }),
          reference: z.object({
            kind: z.enum([
              "clinical-threshold",
              "population-percentile",
              "guideline-band",
            ]),
            low: z.number().nullable(),
            high: z.number().nullable(),
            label: z.string(),
            source: z.string(),
          }),
          personalReference: z
            .unknown()
            .optional()
            .describe(
              "The user's own yardstick, same shape as `reference`, shown beside the scored one. Absent when there is none — the pillar is always GRADED against the reference, never against this.",
            ),
          scoreBasis: z
            .unknown()
            .optional()
            .describe(
              "Which input set the score and by how much. Blood pressure only today: it is the one pillar that scores the WORSE of two axes, so the number alone cannot say which one it came from. A pillar with nothing of the kind to say omits the key.",
            ),
          activityParts: healthScoreActivityParts.optional(),
          noiseFloor: z.number(),
          deltaEligible: z
            .boolean()
            .describe(
              "False for slow markers, which set the level and stay out of the score's noise floor.",
            ),
          deltaIdentity: z.string(),
        }),
        coverage: derivedCoverage,
        confidence: derivedConfidence,
        provenance: derivedProvenance,
      }),
      healthScoreDerivedInsufficient,
    ])
    .describe("Same `Derived<T>` union as the composite."),
});

export const healthScoreReport = z
  .object({
    composite: healthScoreComposite,
    pillars: z
      .array(healthScorePillar)
      .describe("Every pillar the scorer evaluated, eligible or not."),
    delta: z
      .number()
      .nullable()
      .describe(
        "Today's score minus the stored score of the comparison day (the newest stored day in the week that ends seven days back): the move between two points of the score history. Null whenever `deltaReason` explains why there is none.",
      ),
    deltaReason: z
      .enum([
        "algorithm_changed",
        "config_changed",
        "composition_changed",
        "first_eligibility_window",
        "below_noise_floor",
        "no_previous_window",
        "no_current_score",
      ])
      .nullable()
      .describe(
        "Why the delta was suppressed. `config_changed` is the one that is easy to misread as a health event: the person changed their own recipe inside the comparison window, so both windows computed under the new recipe and the arithmetic only looks comparable.",
      ),
    scoreVersion: z
      .number()
      .int()
      .describe(
        "The scoring METHOD's identity, not the schema version. It moves when the rules move, which is what lets a stored day say which rules produced it.",
      ),
    weightGoal: z
      .union([
        z.object({
          status: z.literal("ok"),
          value: z.object({
            currentKg: z.number(),
            target: z.object({ min: z.number(), max: z.number() }),
            distanceKg: z.number(),
            deltaKg: z
              .number()
              .nullable()
              .describe("Positive means the distance to the band narrowed."),
            asOf: z.string(),
            source: z.string(),
          }),
          coverage: derivedCoverage,
          confidence: derivedConfidence,
          provenance: derivedProvenance,
        }),
        healthScoreDerivedInsufficient,
      ])
      .describe("Same `Derived<T>` union again."),
    algorithmNotice: z
      .object({ itemKey: z.string(), dismissed: z.boolean() })
      .nullable()
      .describe(
        "The once-per-account notice that the scoring rules moved; null when there is nothing to say.",
      ),
    compositionNotice: z
      .object({
        itemKey: z.string(),
        left: z.array(z.string()),
        joined: z.array(z.string()),
        dismissed: z.boolean(),
      })
      .nullable()
      .optional()
      .describe(
        "A pillar joined or left the set behind the number since the account's last stored local day. Raised only for a change nobody chose — a method move or a recipe change is the algorithm notice's subject, and raising both would announce one event twice. Null when there is nothing to say.",
      ),
    restMode: z
      .object({
        active: z.literal(true),
        since: z.string().nullable(),
        episodeCount: z.number().int(),
      })
      .nullable()
      .optional()
      .describe(
        "Set on every response this route produces (null when no illness episode is active, or only chronic ongoing ones are: a condition the person lives with frames a dip but never puts the account into Rest Mode). Rest Mode FRAMES the score and never changes it: the number above is left exactly as computed and this attaches the value-free context. Resolved as of the scored window, not a fresh now.",
      ),
    shortLabel: z
      .string()
      .optional()
      .describe(
        `${SCORE_SHORT_LABEL_DESCRIPTION} Set on every response of \`GET /api/analytics\`.`,
      ),
  })
  .meta({
    id: "HealthScoreReport",
    description:
      "The versioned cardiometabolic reference score: the composite, every pillar with its own observation and reference band, the week-over-week delta with the reason it may be absent, the weight-goal derivation and the algorithm notice. Recorded to the score history as a side effect of this read.",
  });

const sleepStageComposition = z
  .object({
    windowDays: z.number().int(),
    nights: z
      .number()
      .int()
      .describe("Nights carrying at least one stage entry in the window."),
    totalMinutes: z
      .number()
      .describe("Sum of every value in `stages` — nights only, naps excluded."),
    stages: z
      .record(z.string(), z.number())
      .describe("Window totals per stage, naps excluded."),
    perNight: z.array(
      z.object({
        dayKey: z
          .string()
          .describe("Wake-day key `YYYY-MM-DD` in the account's timezone."),
        stages: z
          .record(z.string(), z.number())
          .describe(
            "Per-stage minutes of the MAIN night only. `IN_BED` is the session envelope and is carried as such.",
          ),
        napMinutes: z
          .number()
          .optional()
          .describe(
            "Time asleep across the day's naps. ABSENT on a day without one — there is no zero to render and nothing to caption.",
          ),
        napCount: z
          .number()
          .int()
          .optional()
          .describe("Absent alongside `napMinutes`."),
      }),
    ),
  })
  .nullable()
  .describe(
    "Trailing-30-day per-stage breakdown, null when no session in the window carries stage data. Sessions are reconstructed and collapsed to one canonical source per night before the sum, so a dual-source night is not double-counted and a midnight-spanning night is not split across two days.",
  );

export const analyticsDefaultSliceResponse = z
  .object({
    summaries: z.record(z.string(), dataSummary),
    bmi: z
      .number()
      .nullable()
      .describe(
        "Derived from the latest weight and the profile height, one decimal. Null without a height or without a weight reading.",
      ),
    bpInTargetPct: z
      .number()
      .nullable()
      .describe(
        "Trailing-90-day in-target percentage — the headline window. Null without personalised targets (which need a date of birth) or without readings.",
      ),
    bpInTargetPct7d: z.number().nullable(),
    bpInTargetPct30d: z.number().nullable(),
    bpInTargetPctAllTime: z.number().nullable(),
    bpInTargetPctPriorMonth: z.number().nullable(),
    bpInTargetPctPriorYear: z
      .number()
      .nullable()
      .describe(
        "Period-aligned prior windows, so a comparison caption's arithmetic matches its label.",
      ),
    bpInTargetCount90: z
      .number()
      .int()
      .nullable()
      .describe("Readings behind the 90-day figure, for the thin-data gate."),
    bpInTargetSpanDays90: z
      .number()
      .int()
      .nullable()
      .describe("Effective span the 90-day figure actually covers."),
    glucoseByContext: z
      .record(z.string(), dataSummary)
      .nullable()
      .describe(
        "Per-context summaries (`FASTING` / `POSTPRANDIAL` / `RANDOM` / `BEDTIME`, plus `UNSPECIFIED` for readings whose source recorded no meal-time context) over the trailing 30 days, canonical mg/dL. A bucket with no readings is omitted. NULL — not an empty object — when the glucose module is off.",
      ),
    glucoseClinical: glucoseClinicalSchema
      .nullable()
      .describe(
        "The clinical panel over the same 30-day window, always populated when the module is on (even with zero readings, so the client renders the calm still-learning state from an object rather than a missing key). Null when the glucose module is off.",
      ),
    correlations: z
      .object({
        bpCompliance: analyticsCorrelation,
        moodPulse: analyticsCorrelation,
        weightWeekday: analyticsCorrelation,
        degraded: z
          .boolean()
          .describe(
            "Reserved for a load-shedding branch. Pinned false by both current paths — do not branch on it yet.",
          ),
        windowDays: z
          .number()
          .int()
          .describe("The window actually scanned, in days (28 today)."),
        path: z
          .enum(["rollup", "live"])
          .describe(
            "Which read served the measurement side. Falls to `live` for an account more than three hours from UTC, where the rollup table's UTC-midnight day key would slip a calendar day against the mood and intake streams.",
          ),
      })
      .describe(
        "The three pre-defined hypotheses over a 28-day window. Descriptive, never causal.",
      ),
    healthScore: healthScoreReport,
    sleepStages: sleepStageComposition,
    sleepSourceDiscrepancy,
    lastSeenByType: z.record(z.string(), lastSeenSlot),
  })
  .meta({
    id: "AnalyticsDefaultSlice",
    description:
      "The thick default answer: per-type summaries plus BMI, the blood-pressure in-target windows, the glucose blocks, the three correlation hypotheses, the full health-score report, the sleep-stage breakdown and the freshness map. Every block is deterministic — no LLM is reachable from this path.",
  });

export const analyticsQuery = z
  .object({
    slice: z
      .literal("summaries")
      .optional()
      .describe(
        "Send `summaries` for the slim slice. Any OTHER value — including a misspelling — falls through to the thick default rather than 422-ing, so a typo costs latency and not an error.",
      ),
  })
  .meta({ id: "AnalyticsQuery" });

export const analyticsResponse = z
  .union([analyticsDefaultSliceResponse, analyticsSummariesSliceResponse])
  .describe(
    "Which shape arrives is decided by `slice`, not by the data: `?slice=summaries` answers `AnalyticsSummariesSlice`, everything else answers `AnalyticsDefaultSlice`.",
  );

// ── Insights provider settings (`/api/insights/settings`) ─────────────

export const insightsSettingsResponse = z
  .object({
    codexStatus: z
      .string()
      .describe(
        "The account's own ChatGPT-OAuth connection state; `disconnected` when the account row carries none.",
      ),
    codexConnectedAt: isoDateTime()
      .nullable()
      .describe("When that connection was made; null when never connected."),
    codexModel: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The model that last answered on that connection, while the server remembers it. Null without a connection, and until a first answer after a restart. Absent on servers before 1.51.",
      ),
    hasAdminKey: z
      .boolean()
      .describe(
        "Presence only: whether the operator has stored a shared AI key. The key itself never leaves the server.",
      ),
    codexOauthConfigured: z
      .boolean()
      .describe(
        "Whether the operator configured an OAuth client id. False means the connect flow is dead end-to-end, so hide the button rather than sending the user to a login they can never complete.",
      ),
    centralCodexAvailable: z
      .boolean()
      .describe(
        "Presence only: whether the operator has connected the shared central ChatGPT account AND all three of its stored credentials are present. The encrypted credentials themselves are NEVER returned to a non-admin client.",
      ),
    useCentralCodex: z
      .boolean()
      .describe(
        "The account's own opt-in to that shared connection. Off by default everywhere.",
      ),
    privacyMode: z
      .enum(["aggregated", "raw"])
      .describe(
        "What the briefing sends to the provider. `aggregated`: summary figures only. `raw`: also daily, weekly and monthly averages; despite the name it adds no single readings. It covers the briefing alone; status notes and the Coach send dated daily values in both modes. `aggregated` when the account has never chosen.",
      ),
    lastInsightAt: isoDateTime()
      .nullable()
      .describe("When the cached insight text was last written."),
  })
  .meta({
    id: "InsightsSettingsResponse",
    description:
      "The account's AI-provider settings as the settings surface reads them. Every operator-side field is presence-only — no key, token or account id is ever on this wire.",
  });

export const insightsSettingsPutRequest = z
  .object({
    privacyMode: z
      .enum(["aggregated", "raw"])
      .optional()
      .describe(
        "The only field this endpoint writes. Changing it CLEARS the cached insight text and its timestamp, so the next read regenerates under the new mode rather than serving text produced under the old one.",
      ),
  })
  .meta({
    id: "InsightsSettingsPutRequest",
    description:
      "Partial settings update. The body is read key by key rather than parsed as a whole: unknown keys are IGNORED, not refused, and a body that changes nothing recognised is refused with 422 rather than answered as a no-op. `privacyMode` is the only writable field today.",
  });

// ── Target tiles (`GET /api/insights/targets`) ────────────────────────

const targetItem = z
  .object({
    type: z
      .string()
      .describe(
        "Target identity. A MeasurementType token for the vital tiles, and a domain token for the derived ones (sleep, medication compliance, mood, the glucose tiles).",
      ),
    label: z.string().describe("Already-resolved display label."),
    current: z.number().nullable(),
    average30: z.number().nullable(),
    trend: z
      .enum(["up", "down", "stable"])
      .nullable()
      .describe("Null when there is not enough series to call one."),
    unit: z.string(),
    range: z
      .object({ min: z.number(), max: z.number() })
      .nullable()
      .describe(
        "The band the tile grades against, resolved from the account's own profile facts and any personal override. Null when no band can be resolved.",
      ),
    unremarkableMin: z
      .number()
      .optional()
      .describe(
        "v1.51 — on the resting-pulse and blood-pressure tiles without an own target (blood pressure: the systolic side, and only without blood-pressure medication): from here up to `range.min` a value is unremarkable. Draw it without a warning tone and do not call it low.",
      ),
    classification: z
      .object({ category: z.string(), color: z.string() })
      .nullable()
      .describe("Where the current value sits in the band; null without one."),
    source: z
      .string()
      .describe("Provenance token for the 'where this comes from' link."),
    daysInRange7d: z.number().int(),
    daysLogged7d: z.number().int(),
    daysInRange30d: z.number().int(),
    daysLogged30d: z.number().int(),
    lastMetGoalAt: z.string().nullable(),
    streakDays: z.number().int(),
    insufficientData: z
      .boolean()
      .describe(
        "True when the consistency figures are below their floor. Render the calm learning state instead of the strip.",
      ),
    consistency7d: z
      .array(z.enum(["in", "near", "out"]).nullable())
      .describe(
        "Seven day bands, oldest first. A null entry is an UNLOGGED day, which is not the same as an out-of-range one.",
      ),
    details: z
      .object({
        medications: z
          .array(
            z.object({
              name: z.string(),
              compliance7: z
                .number()
                .nullable()
                .describe("Percent; null while no dose was due in 7 days."),
              compliance30: z
                .number()
                .nullable()
                .describe("Percent; null while no dose was due in 30 days."),
            }),
          )
          .optional(),
      })
      .optional()
      .describe(
        "Per-tile extras. Only the medication-compliance tile carries any today; every other tile omits the key.",
      ),
    direction: trendVerdict
      .nullable()
      .optional()
      .describe("v1.43 — which way a change of this target counts."),
    trendSentiment: trendSentiment
      .nullable()
      .optional()
      .describe("v1.43 — the verdict applied to this tile's change."),
  })
  .meta({
    id: "TargetItem",
    description:
      "One target tile: the current value against its band, plus the consistency strip behind it. The tile array's membership varies per account — a medication tile appears only with active medications, and the glucose tiles only with readings.",
  });

export const targetsResponse = z
  .object({
    targets: z
      .array(targetItem)
      .describe(
        "Vital tiles in registry order with the sleep tile spliced in after pulse, then the medication tile when one applies, then the mood tiles, then the glucose tiles.",
      ),
    pageSummary: z.object({
      targetsMetThisWeek: z.number().int(),
      totalTargets: z.number().int(),
      streakHighlight: z
        .object({ metric: z.string(), days: z.number().int() })
        .nullable(),
    }),
    bpDiastolic: z
      .object({
        current: z.number().nullable(),
        average30: z.number().nullable(),
        range: z.object({ min: z.number(), max: z.number() }).nullable(),
      })
      .describe(
        "The diastolic half, carried beside the tiles rather than as one: the blood-pressure tile grades on systolic, and this is what the card needs to render the pair.",
      ),
    profile: z
      .object({
        heightCm: z.number().nullable(),
        age: z.number().int().nullable(),
        gender: z.enum(["MALE", "FEMALE", "OTHER"]).nullable(),
        glucoseUnit: z.string(),
      })
      .describe(
        "The profile facts the bands were resolved from, echoed so a client can explain a band instead of guessing at it.",
      ),
  })
  .meta({
    id: "TargetsResponse",
    description:
      "Per-metric target tiles with their consistency strips, the page-level summary, the diastolic companion figures and the profile facts every band was resolved from. Pure compute over the record's own data; no provider anywhere on the path.",
  });

// ── The AI-provider chain (`/api/insights/provider-chain`) ────────────
//
// Nothing on either wire carries a key, a token or an account id. The GET
// answers provider TYPES and boolean state; the PUT accepts the same. Worth
// stating explicitly because the surface sits next to the credential settings
// and the obvious assumption about it is wrong.

export const providerChainResponse = z
  .object({
    activeProvider: z
      .string()
      .nullable()
      .describe(
        "The provider type the runner would reach first — the head of the RESOLVED chain, which drops disabled entries. Null when the account has none configured.",
      ),
    cachedActiveProvider: z
      .string()
      .nullable()
      .describe(
        "The last provider that actually worked, from the in-process cache. Present when the runner has rerouted to a fallback, so the settings surface can say `active: codex (cached: openai)` instead of leaving the reroute in the logs. In-process, so it resets on restart and can differ between instances.",
      ),
    configuredChain: z
      .array(
        z.object({
          providerType: z.string(),
          enabled: z
            .boolean()
            .describe("Whether the runner may reach this entry."),
          available: z
            .boolean()
            .describe(
              "Always `true` today. Reserved for rendering an unconfigured slot with a needs-setup pill; do not branch on it as if it reported credential presence.",
            ),
        }),
      )
      .describe(
        "The PERSISTED chain in priority order, disabled entries INCLUDED — that is the difference from `activeProvider`, and it is deliberate: reading the resolved list here once made a disabled entry vanish from the settings list along with its toggle position.",
      ),
  })
  .meta({
    id: "ProviderChainResponse",
    description:
      "The account's AI-provider chain as the settings surface reads it. Provider TYPES and boolean state only — no key, token or account id is ever on this wire.",
  });

export const providerChainPutRequest = providerChainPutSchema.meta({
  id: "ProviderChainPutRequest",
  description:
    "Replaces the account's provider chain wholesale. No credential is written or read here — only which provider types exist, in what order, which are enabled, and the reasoning setting of the Local and OpenAI-compatible entries.",
});

// ── Named provider chains (`/api/insights/provider-chains`, #1404) ─────

export const namedChainsResponse = z
  .object({
    chains: z
      .array(namedChainSchema)
      .describe("The account's named chains, in the order they were saved."),
    defaultChainId: z
      .string()
      .nullable()
      .describe(
        "The named chain every unattached capability follows, or null for the main chain.",
      ),
    attachments: z
      .partialRecord(z.enum(AI_CAPABILITY_KEYS), z.string())
      .describe(
        "Capability → chain id. An attached capability uses exactly its chain's entries in their order and nothing else; one left out follows the default chain under its own rules (documents prefer a local entry, lab scans keep the chain order).",
      ),
    mainChain: z
      .array(z.enum(PROVIDER_CHAIN_TYPES))
      .describe(
        "The enabled entries of the main chain in order, for showing what Default means.",
      ),
    providers: z
      .array(
        z.object({
          providerType: z.enum(PROVIDER_CHAIN_TYPES),
          available: z
            .boolean()
            .describe(
              "Whether the account holds a usable credential for it (presence only; a dead key still reads true). An entry that is not available never serves.",
            ),
          egress: z
            .enum(["local", "external"])
            .describe(
              "`local` keeps the input on the machine; `external` sends it to a third-party AI service.",
            ),
        }),
      )
      .describe("Every provider type a chain may list."),
  })
  .meta({
    id: "NamedChainsResponse",
    description:
      "The account's named provider chains and attachments. Provider TYPES, names and capability keys only. Whether a capability is available is published on `/api/auth/me` (`ai`), resolved through these chains.",
  });

export const namedChainsPutRequest = namedChainsPutSchema.meta({
  id: "NamedChainsPutRequest",
  description:
    "Replaces the named chains, the default and the attachments wholesale. The main chain is not touched. No credential is written or read here.",
});

// ── Read-only advisor + generation (`/api/insights/generate`) ─────────

export const insightsGenerateReadQuery = z
  .object({
    warm: z
      .string()
      .optional()
      .describe(
        "`0` reads without enqueueing a warm, and `revalidating` is then false: for the poll that settles a regenerate the client stopped waiting for, while its inline generation still runs. Any other value, or none, is the default read.",
      ),
  })
  .meta({ id: "InsightsGenerateReadQuery" });

export const insightsGenerateReadResponse = z
  .object({
    insights: z
      .record(z.string(), z.unknown())
      .nullable()
      .describe(
        "The cached insight payload from the account's cache row, with its `dailyBriefing` resolved for today: null when the text was generated on an earlier calendar day in the account's timezone (or carries no `briefingGeneratedAt`, the moment it was generated), otherwise without the signals of the day whose reading-backed metric has no reading today, and with each signal delta at its metric's display precision in the reader's number format. Null when nothing is cached or the stored row failed to parse — the two are indistinguishable here, and the second also silently enqueues a repair.",
      ),
    cached: z
      .boolean()
      .describe("True when a payload was served from the cache."),
    cachedAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "When that payload was written. Present only on the cached branch — the empty branch omits the key rather than sending null.",
      ),
    legacyPayload: z
      .boolean()
      .describe(
        "True when the cached payload predates the rationale fields, so the client can offer a regenerate. Never auto-regenerated: that would burn a rate-limit token on a cache hit without the user asking.",
      ),
    revalidating: z
      .boolean()
      .describe(
        "True when this read enqueued an out-of-band warm because the cache was stale or missing AND a provider exists. Poll (bounded) until it clears rather than sitting on the stale payload.",
      ),
    hasProvider: z
      .boolean()
      .describe(
        "False when no AI provider is configured anywhere. The served briefing can then NEVER refresh — no warm pass will fill it — so pair its age with a connect-a-provider affordance and stop polling.",
      ),
    generationFailed: z
      .boolean()
      .describe(
        "True when the most recent generation attempt failed after the last successful one. The last good text is still served, so this is the only honest signal that what is shown is held rather than fresh.",
      ),
    generationFailureClass: z
      .string()
      .nullable()
      .describe(
        "Coarse class of that failure, so the empty state can point at the right lever (raise the response timeout versus re-check the provider). Null when the last attempt succeeded.",
      ),
    briefingOmittedReason: z
      .literal("ungrounded")
      .nullable()
      .describe(
        "Non-null when a generation SUCCEEDED but the grounding gate withheld the briefing — a different state from `generationFailed`, and the reason the card can say 'withheld' instead of showing a silent empty tile.",
      ),
  })
  .meta({
    id: "InsightsGenerateReadResponse",
    description:
      "The read-only advisor payload. This route NEVER calls a provider: it serves the cache and, when the cache is stale and a provider exists, enqueues a warm out of band.",
  });

export const insightsGeneratePostRequest = z
  .object({
    force: z
      .boolean()
      .optional()
      .describe(
        'Send `true` to bypass the 24-hour cache and generate now. Anything other than the boolean `true` — including the string `"true"` — is treated as absent. Forcing also means an exhausted hourly quota answers an honest 429 instead of degrading to the cached payload.',
      ),
  })
  .meta({
    id: "InsightsGeneratePostRequest",
    description:
      "Optional body for the generating POST. Capped at 16 KiB. `userId` is taken from the session or the Bearer token and is never a body field.",
  });

export const insightsGeneratePostResponse = z
  .object({
    insights: z
      .record(z.string(), z.unknown())
      .describe(
        "The insight payload, fresh or cached depending on `cached`, with its `dailyBriefing` resolved for today exactly as on the read GET. A cached briefing generated on an earlier calendar day never short-circuits an account with a provider: like a briefingless cache, it regenerates, and degrades to the cached payload on an exhausted quota.",
      ),
    cached: z.boolean(),
    cachedAt: isoDateTime()
      .optional()
      .describe("Present on the cached branch only."),
    legacyPayload: z.boolean(),
    briefingOmittedReason: z
      .literal("ungrounded")
      .nullable()
      .optional()
      .describe(
        "Non-null when the grounding gate stripped the briefing from THIS generation. Present on the freshly-generated branch.",
      ),
  })
  .meta({
    id: "InsightsGeneratePostResponse",
    description:
      "The generating POST's answer. A 200 does not mean a provider was called — a cache hit inside the 24-hour window, and an exhausted hourly quota on a briefingless cache, both answer 200 with `cached: true`.",
  });

// ── Coach read strip (`/api/insights/coach-read`) ─────────────────────

export const coachReadQuery = z
  .object({
    metric: measurementTypeEnum.describe(
      "The metric the strip is about. Closed enum: an unknown value 422s.",
    ),
  })
  .meta({ id: "CoachReadQuery" });

export const coachReadStripResponse = z
  .object({
    baseline: z
      .object({
        low: z.number().describe("Robust lower edge of the personal range."),
        high: z.number().describe("Robust upper edge."),
        latest: z
          .number()
          .describe(
            "The latest reading, same units. Today's only when `latestIsToday` is true; otherwise it is from `latestDate`.",
          ),
        latestDate: z
          .string()
          .regex(/^\d{4}-\d{2}-\d{2}$/)
          .describe(
            "Calendar day of the latest reading in the account's time zone, `YYYY-MM-DD`.",
          ),
        latestIsToday: z
          .boolean()
          .describe(
            "True when `latestDate` is today in the account's time zone. When false, a client names the reading's date instead of calling it today's.",
          ),
        placement: z.enum(["within", "above", "below"]),
        sampleDays: z
          .number()
          .int()
          .describe("Distinct days behind the band, for transparency."),
        basis: z
          .literal("sameHours")
          .optional()
          .describe(
            "Present when today is still in progress for a metric whose day mean moves with the hour (blood glucose) or a step-like total (steps, active energy, distance, flights). `latest` is then today's mean or running total so far and `low` / `high` the usual range for the same hours of the earlier days, not the whole-day band; a client naming the range says it is the one for this time of day. Absent for the whole-day comparison.",
          ),
      })
      .nullable()
      .describe(
        "Line one. Null when the band could not be established or there is no reading to place — and then `learning` is true. Mutually exclusive with it.",
      ),
    learning: z
      .boolean()
      .describe(
        "True when history is below the engine's seven-day floor or there are no readings. Render 'still learning your range' rather than inventing one.",
      ),
    driver: z
      .object({
        note: z
          .string()
          .describe(
            "An already-localised, conservative, descriptive sentence the client prints VERBATIM. Never causal. Written in the reader's language server-side, which is why it is not a key.",
          ),
        behaviour: z.string().describe("Lower-cased behaviour label."),
        outcome: z.string().describe("Lower-cased outcome label."),
      })
      .nullable()
      .describe(
        "Line two: the single strongest lagged association whose outcome is this metric. Null when none clears the effect-size floor, and null when the correlation read failed — the failure is deliberately swallowed so a hiccup there never sinks line one.",
      ),
  })
  .meta({
    id: "CoachReadStrip",
    description:
      "The two server-authoritative lines a metric sub-page renders above its chart. Pure compute over the baseline and correlation engines — no provider call, no cache table — so web and native decode the same resolved DTO.",
  });

// ── Period narrative (`/api/insights/narrative`) ──────────────────────

export const narrativeQuery = z
  .object({
    period: z
      .enum(NARRATIVE_PERIOD_VALUES as [string, ...string[]])
      .describe("Which retrospective to read. Closed enum: unknown 422s."),
    locale: z
      .string()
      .optional()
      .describe(
        "Override the reader's resolved locale. The narrative row is keyed per locale, so this selects a different stored row rather than translating one; an unrecognised value falls back to the app default instead of 422-ing.",
      ),
  })
  .meta({ id: "NarrativeQuery" });

export const narrativeResponse = z
  .object({
    period: z.string().describe("Echoes the requested period."),
    locale: z.string().describe("The locale the row was read for."),
    narrative: z
      .object({
        text: z.string().describe("The retrospective prose, rendered as-is."),
        provenance: z
          .string()
          .describe(
            "Where the text came from — provider prose or the deterministic non-causal fallback a provider-less account gets.",
          ),
        updatedAt: isoDateTime(),
      })
      .nullable()
      .describe(
        "Null when no row exists for this period and locale yet, and when the stored row is model-written while the `periodNarrative` capability is unavailable (a deterministic row is always served).",
      ),
    revalidating: z
      .boolean()
      .describe(
        "True when this read enqueued a warm. Always FALSE on a delegated request even when the row is stale: this route warms unconditionally rather than on a miss, so a manager's first navigation here would otherwise be an egress of the owner's record the owner never asked for. The stale row is still served; only the warm is withheld. Also false while `periodNarrative` is unavailable and a servable row exists.",
      ),
    ai: aiCapabilityState.describe(
      "The `periodNarrative` capability behind model-written narratives.",
    ),
  })
  .meta({
    id: "NarrativeResponse",
    description:
      "The latest generated period retrospective. Read-only by construction — it never blocks on a provider, serves the last good row immediately, and warms out of band.",
  });

// ── GLP-1 therapy timeline (`/api/insights/glp1-timeline`) ────────────

export const glp1TimelineQuery = z
  .object({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .default(60)
      .describe(
        "Entry cap, 1..200, default 60. A non-integer, out-of-range or non-numeric value falls back to the default rather than 422-ing.",
      ),
  })
  .meta({ id: "Glp1TimelineQuery" });

export const glp1TimelineResponse = z
  .object({
    hasGlp1: z
      .boolean()
      .describe(
        "False when the record holds no medication classified GLP-1. `entries` is then empty and the surface hides cleanly.",
      ),
    entries: z
      .array(
        z.object({
          date: isoDateTime().describe(
            "When it happened. A `side-effect` entry is a DAY rather than an instant, and is stamped at 12:00 UTC of that day so it sorts — do not read it as a capture time.",
          ),
          kind: z.enum([
            "dose-change",
            "injection",
            "inventory",
            "side-effect",
          ]),
          medicationName: z
            .string()
            .optional()
            .describe("Absent on a `side-effect` entry."),
          doseValue: z.number().optional(),
          doseUnit: z.string().optional(),
          doseDelta: z
            .enum(["up", "down"])
            .nullable()
            .optional()
            .describe("Titration direction against the previous step."),
          note: z
            .string()
            .nullable()
            .optional()
            .describe("The titration note, decrypted."),
          injectionSite: z.string().nullable().optional(),
          inventoryDelta: z.number().int().optional(),
          reason: z.string().optional(),
          tags: z
            .array(
              z.enum([
                "nausea",
                "constipation",
                "diarrhea",
                "fatigue",
                "appetite-loss",
                "heartburn",
                "headache",
              ]),
            )
            .optional()
            .describe(
              "Catalogue keys of the side effects tagged that day, deduplicated. These are STABLE KEYS, not the strings the entries were written with: the capture chip writes its label in the writer's language, and the matcher indexes every shipped locale's label back to the key, so the same recorded symptom yields the same key whether it was tagged in German, English, Spanish, French, Italian or Polish. Render the key in the reader's own language rather than echoing it. A mood tag that is not a catalogue side effect — anything the user typed freehand — is not reported here; it is not a side effect, and a therapy timeline is not the place for the rest of somebody's day.",
            ),
        }),
      )
      .describe(
        "Newest first, capped at `limit`. A heterogeneous union: which optional keys are present depends on `kind`, and no entry carries all of them.",
      ),
    medications: z
      .array(z.object({ id: z.string(), name: z.string() }))
      .describe(
        "Every medication classified GLP-1 in the record, whatever `limit` cut from `entries`. Read this, not the entry names, to know which medications are GLP-1: a medication whose events are all older than the newest `limit` entries has none in `entries`. Empty when `hasGlp1` is false.",
      ),
  })
  .meta({
    id: "Glp1TimelineResponse",
    description:
      "A chronological merge of the GLP-1-relevant events the record holds: titration steps, injections with their sites, legacy stock-ledger movements, and side-effect-tagged mood days from the trailing 90 days. Inventory entries come from the legacy running-sum ledger only, so a medication tracked with per-container inventory shows none.",
  });

// ── Intraday pulse (`/api/insights/pulse/intraday`) ───────────────────

export const intradayPulseQuery = z
  .object({
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe(
        "The local day to read. Defaults to the record's local today. Anything but a `YYYY-MM-DD` literal is a 422 — this parameter is strict where most of the surface's date filters are forgiving.",
      ),
  })
  .meta({ id: "IntradayPulseQuery" });

export const intradayPulseResponse = z
  .object({
    dateKey: z.string().describe("The local day that was read."),
    timezone: z.string().describe("The zone the day was anchored to."),
    bucketMinutes: z.number().int().describe("Width of one bucket."),
    series: z
      .array(
        z.object({
          startMinute: z
            .number()
            .int()
            .describe("Minutes since local midnight at the bucket start."),
          mean: z.number(),
          count: z
            .number()
            .int()
            .describe(
              "Raw samples behind the mean. A bucket below the density floor is a GAP that breaks a candidate tension run, not a thin data point — a lone reading is a point, not a bucket.",
            ),
          min: z
            .number()
            .optional()
            .describe("Bucket low, when the source carries a spread."),
          max: z.number().optional().describe("Bucket high, same condition."),
        }),
      )
      .describe("The day's shape, ascending."),
    baseline: z
      .number()
      .nullable()
      .describe("The resting baseline the day was judged against."),
    baselineSource: z
      .enum(["resting", "proxy", "none"])
      .describe(
        "`resting` from recorded resting heart rate, `proxy` when those rows are stale or absent and the pulse history stood in, `none` when no baseline could be formed.",
      ),
    tension: z
      .object({
        startMinute: z.number().int(),
        endMinute: z.number().int(),
        partOfDay: z.enum(["morning", "afternoon", "evening", "night"]),
        meanHr: z.number(),
        baseline: z.number(),
        hrvConfirmed: z
          .boolean()
          .describe("True when intraday HRV independently confirmed it."),
      })
      .nullable()
      .describe(
        "At most ONE cautious elevated-at-rest window, and only when every confidence gate holds — the bar is set high and under-flagging is the intended failure mode. ALWAYS null on an `hourly` day, because a tension read needs per-sample resolution.",
      ),
    resolution: z
      .enum(["tenMin", "hourly"])
      .describe(
        "`tenMin` when the series was folded from live raw samples, `hourly` when the day fell outside the dense-retention window and the coarser folded tier answered instead. An older day reads back coarser rather than empty.",
      ),
  })
  .meta({
    id: "IntradayPulseResponse",
    description:
      "One local day's intraday heart-rate shape, plus at most one cautious elevated-at-rest window. Computed from raw samples through the read-swap pattern rather than persisted as ten-minute rollups for all history. Awareness only, never a diagnosis.",
  });

// ── Intraday SpO2 / HRV (`/api/insights/intraday`) ────────────────────

export const intradayVitalQuery = z
  .object({
    kind: z
      .enum(["spo2", "hrv"])
      .describe(
        "Which readings: SpO2, or HRV (SDNN or RMSSD, whichever holds more that day).",
      ),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe(
        "The local day to read. Defaults to the record's local today. Anything but a `YYYY-MM-DD` literal is a 422.",
      ),
  })
  .meta({ id: "IntradayVitalQuery" });

export const intradayVitalResponse = z
  .object({
    dateKey: z.string().describe("The local day that was read."),
    timezone: z.string().describe("The zone the day was anchored to."),
    kind: z.enum(["spo2", "hrv"]),
    type: measurementTypeEnum
      .nullable()
      .describe(
        "The type charted: `OXYGEN_SATURATION`, or for HRV `HEART_RATE_VARIABILITY` (SDNN) or `HRV_RMSSD`, the one with more samples that day, the account's measure on a tie. Null when the day holds no reading.",
      ),
    source: measurementSourceEnum
      .nullable()
      .describe(
        "The one source charted: of the sources with readings that day, the one the account's source order ranks first. Null with `type`.",
      ),
    unit: z.string().describe("Canonical unit of `type`."),
    bucketMinutes: z.number().int().describe("Width of one bucket."),
    series: z
      .array(
        z.object({
          startMinute: z
            .number()
            .int()
            .describe("Minutes since local midnight at the bucket start."),
          mean: z.number(),
          count: z.number().int().describe("Readings behind the mean."),
          min: z.number().optional().describe("Bucket low."),
          max: z.number().optional().describe("Bucket high."),
        }),
      )
      .describe(
        "The day's readings, ascending. A provider's one value a night (Garmin's nightly SpO2 and HRV averages) is not a reading and is not in it.",
      ),
    resolution: z
      .enum(["tenMin", "hourly"])
      .describe(
        "`tenMin` from live readings, `hourly` from the dense fold's hourly means when the day is outside the raw window.",
      ),
  })
  .meta({
    id: "IntradayVitalResponse",
    description:
      "One local day of SpO2 or HRV readings in ten-minute buckets, the read behind the intraday chart on the SpO2 and HRV pages.",
  });

export const scoreHistoryQuery = z
  .object({
    score: z
      .enum(SCORE_HISTORY_IDS)
      .describe(
        "The score. `HEALTH_SCORE` reads the stored day scores, `READINESS` the nightly readiness blend, `SLEEP_SCORE` the per-night sleep score, `STRESS_SCORE` and `STRAIN_SCORE` (1.50, `insights.score-detail-v2`) the nightly jobs' day scores, a strain from a band alone as a share of the band's scale.",
      ),
    days: z.coerce
      .number()
      .int()
      .min(1)
      .max(SCORE_HISTORY_MAX_DAYS)
      .describe(
        `Trailing window in local calendar days ending today (1–${SCORE_HISTORY_MAX_DAYS}). The score page's "All values" sends 30, 90, or ${SCORE_HISTORY_MAX_DAYS} for "All". Out of range is a 422, never a silent clamp.`,
      ),
    locale: localeOverride,
  })
  .meta({ id: "ScoreHistoryQuery" });

export const scoreHistoryResponse = z
  .object({
    score: z.enum(SCORE_HISTORY_IDS),
    days: z.number().int().describe("The window the request asked for."),
    points: z
      .array(
        z.object({
          day: z
            .string()
            .describe(
              "The local calendar day the value describes, `YYYY-MM-DD`; the day the day view opens for it.",
            ),
          value: z.number().int().min(0).max(100),
          seamBreak: z
            .boolean()
            .describe(
              "True on the first day scored under a different recipe (what counts, or the algorithm version) than the day before. Draw no line from the previous point to this one: the values either side are averages of different things. Only the health score has seams; never true on the first point.",
            ),
        }),
      )
      .describe(
        "One point per day that has a value, oldest first. A day without one is absent, never zero.",
      ),
    band: z
      .object({
        lo: z.number().int(),
        hi: z.number().int(),
        n: z.number().int().describe("Days the range was formed from."),
      })
      .nullable()
      .describe(
        "The person's usual range behind the newest point: median and scaled MAD of the values in the 30 days before it, from its own side of the last seam. Null with fewer than seven such days. Describes, does not grade.",
      ),
    shortLabel: z.string().describe(SCORE_SHORT_LABEL_DESCRIPTION),
  })
  .meta({
    id: "ScoreHistoryResponse",
    description:
      "One score's daily course over a trailing window, for a history chart with a day per point.",
  });
