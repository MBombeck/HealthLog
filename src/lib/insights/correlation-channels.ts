/**
 * The channels the correlation scan pairs: the fixed keys of the channels
 * that are not a single measurement type, the extended families, the
 * curated behaviour and outcome matrix, and the channels that never reach a
 * model. Split out of `correlation-discovery.ts`, which holds the engine;
 * this list grows with every source the scan learns to read.
 */

import type { Locale } from "@/lib/i18n/config";
import { translateOrNull } from "@/lib/i18n/translate-code";
import { NEWER_NUTRIENT_CODES } from "@/lib/nutrients/catalog";

/** Namespace prefix for one of the person's own metrics, by its id. */
export const CUSTOM_METRIC_CHANNEL_PREFIX = "CUSTOM_METRIC:";

/** Namespace prefix for a RATED-mood-factor discovery channel (v1.14.0). */
export const FACTOR_CHANNEL_PREFIX = "FACTOR:";

/**
 * Stable channel key for the daily medication-compliance
 * adherence rate (per-day taken/scheduled, 0–100). Sourced from the compliance
 * engine's unified dose-history ledger, NOT a `MeasurementType`, so the caller
 * builds its series separately (the way MOOD is read from MoodEntry) and folds
 * it in. A BEHAVIOUR channel: the actionable, high-value direction is
 * "adherence dip today → a worse outcome tomorrow" (next-day symptom flare or a
 * vital drifting), so compliance lags the outcome by a day like every other
 * behaviour. It forms its own `metricFamily`, so the only pair the loop skips is
 * the compliance→compliance self-lag.
 */
export const MEDICATION_COMPLIANCE_CHANNEL_KEY = "MEDICATION_COMPLIANCE";

/**
 * Stable channel key for the daily symptom-severity /
 * functional-impact burden (0–3; 0 = healthy, 3 = bedbound). Sourced from the
 * illness day-log (`functionalImpact`, else max linked symptom severity), NOT a
 * `MeasurementType`. It rides BOTH roles like MOOD: as an OUTCOME it surfaces
 * "adherence dip today → symptom flare tomorrow"; as a BEHAVIOUR it surfaces
 * "symptom burden today → a vital drifting tomorrow". The same-family guard
 * skips only the symptom→symptom self-lag. The series is built only across the
 * span the user actually logs illness (healthy days inside that span = 0); a
 * user who never logs illness yields an EMPTY series that degrades to absent —
 * never a spurious all-zero constant that could fabricate a link.
 */
export const SYMPTOM_SEVERITY_CHANNEL_KEY = "SYMPTOM_SEVERITY";

/**
 * The Dawarich movement context as two BEHAVIOUR channels: minutes
 * away from home and the day's total distance. Both share the `MOVEMENT`
 * family (a day far from home is a day with distance; pairing the two with
 * each other would be a tautology) and pair at the default next-day lag:
 * "a day out, then the night's sleep". Owned by the environment module.
 */
export const MOVEMENT_AWAY_CHANNEL_KEY = "MOVEMENT_AWAY";
export const MOVEMENT_DISTANCE_CHANNEL_KEY = "MOVEMENT_DISTANCE";

// ─── v1.44 — the extended channel families ─────────────────────────────────
//
// Folded by the assembler beside the declared matrix rather than into
// `DISCOVERY_BEHAVIOURS` / `DISCOVERY_OUTCOMES`: those two lists also feed the
// per-metric status fingerprint (`status-cache.ts`), and a channel added there
// would make every written assessment card go stale on a reading of a type no
// card is about. Every family below is a behaviour except State of Mind, and
// each degrades to absent below the n ≥ 20 floor like every other channel.

/** Daily water intake (mL), from the nutrient log. Owned by `nutrients`. */
export const HYDRATION_CHANNEL_KEY = "HYDRATION";
/** Daily caffeine intake (mg), from the nutrient log. Owned by `nutrients`. */
export const CAFFEINE_CHANNEL_KEY = "CAFFEINE";
/** Daily energy balance (kcal); a day missing an input is no point. `nutrients`. */
export const ENERGY_BALANCE_CHANNEL_KEY = "ENERGY_BALANCE";
/** One micronutrient's daily intake: `NUTRIENT:<catalog code>`. */
export const NUTRIENT_CHANNEL_PREFIX = "NUTRIENT:";
/**
 * Days with alcohol, from the `alcohol` tag on mood entries: 1 on a day with a
 * tagged entry, 0 on a day with entries and no tag, nothing on a day without
 * an entry. Owned by `mood`. AUDIT-C is not a channel: it is a questionnaire
 * answered every few months about the past year, and has no day to pair.
 */
export const ALCOHOL_CHANNEL_KEY = "ALCOHOL";
/** Minutes of workout per day, one per session. Owned by `workouts`. */
export const WORKOUT_MINUTES_CHANNEL_KEY = "WORKOUT_MINUTES";
/** The day's heart-rate training impulse (TRIMP). Owned by `workouts`. */
export const TRAINING_LOAD_CHANNEL_KEY = "TRAINING_LOAD";

/**
 * A day's exercise minutes from every device that reports them, by the one
 * definition (`device-exercise-minutes.ts`): Apple's exercise ring, Garmin's
 * and Withings' moderate and vigorous minutes. The key is the type it was
 * first read from, so the patterns stored under it keep their identity.
 */
export const EXERCISE_MINUTES_CHANNEL_KEY = "EXERCISE_MINUTES";

/** Day totals read as behaviours (minutes per day). */
export const EXTENDED_BEHAVIOUR_TYPES = [
  EXERCISE_MINUTES_CHANNEL_KEY,
  "STAND_MINUTES",
  "MINDFUL_MINUTES",
  // Phone usage from the Android sync. The evening share pairs with the
  // night that follows (D -> D+1 sleep), the question it is collected for.
  "SCREEN_TIME",
  "SCREEN_TIME_EVENING",
] as const;

/**
 * Channels no shipped app has a name for in its own table. A pair carries
 * their translated name as `behaviourLabel`, so an app shows that instead of
 * a word made from the key.
 */
const SERVER_NAMED_CHANNELS: ReadonlySet<string> = new Set([
  MOVEMENT_AWAY_CHANNEL_KEY,
  MOVEMENT_DISTANCE_CHANNEL_KEY,
  "SCREEN_TIME",
  "SCREEN_TIME_EVENING",
  ...NEWER_NUTRIENT_CODES.map((code) => `${NUTRIENT_CHANNEL_PREFIX}${code}`),
]);

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** German nouns keep their capital; only these open with an adjective. */
const GERMAN_ADJECTIVE = /^(?:Gesättigte|Ungesättigte|Einfach|Mehrfach) /;

/**
 * A nutrient channel as a sentence words it. The catalogue's names are labels
 * and open with a capital, which running text drops, except where the frame
 * quotes the name (Polish, Russian) and in "DHA" or "Vitamin A" in German.
 */
export function nutrientChannelName(
  key: string,
  t: Translate,
  locale: Locale,
): string {
  const code = key.slice(NUTRIENT_CHANNEL_PREFIX.length);
  const name =
    translateOrNull(t, `nutrients.names.${code}`) ?? code.replace(/_/g, " ");
  const lower =
    locale === "de"
      ? GERMAN_ADJECTIVE.test(name)
      : locale !== "pl" && locale !== "ru";
  return t("insights.correlation.channelNutrient", {
    nutrient: lower
      ? name
          .replace(/^(?:IJ|\p{Lu})(?=\p{Ll})/u, (c) =>
            c.toLocaleLowerCase(locale),
          )
          // "维生素 A 摄入量": Chinese sets a space after a Latin letter.
          .replace(/[A-Za-z0-9]$/, locale === "zh-CN" ? "$& " : "$&")
      : name,
  });
}

/**
 * The name a pair publishes for `key`, worded as the sentence words it, or
 * undefined when apps have one.
 */
export function publishedChannelName(
  key: string,
  t: Translate,
  locale: Locale,
): string | undefined {
  if (!SERVER_NAMED_CHANNELS.has(key)) return undefined;
  return key.startsWith(NUTRIENT_CHANNEL_PREFIX)
    ? nutrientChannelName(key, t, locale)
    : t(`insights.correlation.channel.${key}`);
}

/** Apple Health readings read as outcomes. */
export const EXTENDED_OUTCOME_TYPES = ["STATE_OF_MIND_VALENCE"] as const;

/**
 * Room-climate readings, paired with the night's sleep only. The value is the
 * mean of the readings between 21:00 and 07:00 local time, keyed on the day
 * the person woke up, so it pairs with that night's sleep at lag 0.
 */
export const INDOOR_CLIMATE_TYPES = [
  "INDOOR_CO2",
  "INDOOR_TEMPERATURE",
  "INDOOR_HUMIDITY",
] as const;
export const INDOOR_CLIMATE_TARGETS: readonly string[] = ["SLEEP_DURATION"];

/** Every fixed channel key the extended families can write. */
export const EXTENDED_CHANNEL_KEYS: readonly string[] = [
  HYDRATION_CHANNEL_KEY,
  CAFFEINE_CHANNEL_KEY,
  ENERGY_BALANCE_CHANNEL_KEY,
  ALCOHOL_CHANNEL_KEY,
  WORKOUT_MINUTES_CHANNEL_KEY,
  TRAINING_LOAD_CHANNEL_KEY,
  ...EXTENDED_BEHAVIOUR_TYPES,
  ...EXTENDED_OUTCOME_TYPES,
  ...INDOOR_CLIMATE_TYPES,
];

/**
 * Channels whose pairs are statistics for the person only and never reach a
 * model: the Coach tool, the period narrative and the assessment cards drop
 * every pair that touches one. State of Mind and mindfulness sit in the
 * report's sensitive group and are kept out of the Coach snapshot and MCP;
 * alcohol reaches a model only through the health profile's own opt-in.
 *
 * The scan itself is the same on every surface, so the statistics of the
 * remaining pairs do not depend on who is reading; the fence is applied to
 * the result.
 */
export const MODEL_FENCED_CHANNELS: ReadonlySet<string> = new Set([
  "STATE_OF_MIND_VALENCE",
  "MINDFUL_MINUTES",
  ALCOHOL_CHANNEL_KEY,
]);

/** Drop the pairs that touch a {@link MODEL_FENCED_CHANNELS} channel. */
export function withoutModelFencedPairs<
  T extends { behaviour: string; outcome: string },
>(pairs: readonly T[]): T[] {
  return pairs.filter(
    (p) =>
      !MODEL_FENCED_CHANNELS.has(p.behaviour) &&
      !MODEL_FENCED_CHANNELS.has(p.outcome),
  );
}

/**
 * Discovery channels that are NOT `MeasurementType` enum
 * values: each is backed by a different model (MOOD → MoodEntry,
 * MEDICATION_COMPLIANCE → the dose-history ledger, SYMPTOM_SEVERITY → the
 * illness day-log). EVERY caller that derives a `MeasurementType[]` list from
 * `DISCOVERY_BEHAVIOURS` / `DISCOVERY_OUTCOMES` to feed a Prisma
 * `measurement.findMany({ where: { type: { in } } })` MUST exclude these — a
 * non-enum string in the `IN (...)` list errors the Postgres enum cast. Use
 * {@link discoveryMeasurementTypes} (or this set) rather than re-spelling the
 * `k !== "MOOD"` filter, so a future non-measurement channel cannot be missed at
 * one call site and crash its query.
 */
export const NON_MEASUREMENT_DISCOVERY_CHANNELS: ReadonlySet<string> = new Set([
  "MOOD",
  MEDICATION_COMPLIANCE_CHANNEL_KEY,
  SYMPTOM_SEVERITY_CHANNEL_KEY,
]);

/**
 * The subset of `keys` that ARE real `MeasurementType`
 * enum values (i.e. excluding every {@link NON_MEASUREMENT_DISCOVERY_CHANNELS}
 * channel), safe to splice into a Prisma `type IN (...)` filter. The cast is the
 * caller's existing `as MeasurementType[]` assertion — this only drops the
 * non-enum keys first.
 */
export function discoveryMeasurementTypes(keys: readonly string[]): string[] {
  return keys.filter((k) => !NON_MEASUREMENT_DISCOVERY_CHANNELS.has(k));
}

/**
 * The curated discovery matrix — the channels the engine pairs. Behaviours
 * (lag sources) on the left, outcomes (lag targets) on the right.
 *
 * Medication compliance is NOW a behaviour channel (its
 * cadence-aware per-day rate comes from the compliance engine's dose-history
 * ledger; the caller builds the series and folds it in, the way MOOD is read
 * from MoodEntry). Symptom severity rides both roles (see the OUTCOMES note).
 * Both are sparse, noisy inputs — the engine's existing n ≥ 20 / p < 0.05 /
 * BH-FDR / effect-size-floor / shrinkage gates apply UNCHANGED, so a thin
 * compliance or symptom series cannot surface a confident driver.
 */
export const DISCOVERY_BEHAVIOURS = [
  "TIME_IN_DAYLIGHT",
  "MOOD",
  "BLOOD_GLUCOSE",
  "BLOOD_PRESSURE_SYS",
  "ACTIVITY_STEPS",
  // Sleep duration as a lag SOURCE too (it was outcome-only). This
  // opens the clinically-obvious "poor sleep last night → next-day mood / HRV /
  // a vital drifting" direction. The same-family guard collapses only the
  // sleep→sleep self-lag (the key is its own family), so sleep stays free to
  // pair cross-domain. The daily series is the same per-day collapse the outcome
  // role already uses, so neither role sees a fabricated value.
  "SLEEP_DURATION",
  // Daily adherence rate as a lag source: the high-value
  // "adherence dip today → a worse outcome tomorrow" direction.
  MEDICATION_COMPLIANCE_CHANNEL_KEY,
  // Symptom burden as a lag source too: "more symptomatic
  // today → a vital drifting tomorrow". Mirrored as an outcome below.
  SYMPTOM_SEVERITY_CHANNEL_KEY,
] as const;

export const DISCOVERY_OUTCOMES = [
  "SLEEP_DURATION",
  "HEART_RATE_VARIABILITY",
  // The nightly RMSSD series (WHOOP, Oura, Polar, Fitbit, Google Health) as
  // its own outcome. It is not merged into the SDNN channel: the estimators
  // differ in scale, so one series of both would correlate the switch between
  // devices rather than the body. Neither HRV channel is a behaviour, so the
  // two never pair with each other.
  "HRV_RMSSD",
  "RESTING_HEART_RATE",
  "WEIGHT",
  // Blood pressure as an OUTCOME (it was behaviour-only). This makes
  // the clinically-obvious "medication adherence → next-day BP control" link
  // discoverable (compliance reached HRV / RHR / weight but never BP). Both
  // components are added so diastolic — previously never a candidate channel at
  // all — can correlate too. The same-family guard skips every
  // BP-behaviour → BP-outcome self/cross-component lag (serial autocorrelation),
  // so only genuine cross-domain behaviours (compliance, mood, daylight, …) →
  // BP survive. BH-FDR controls the wider pair family this opens up.
  "BLOOD_PRESSURE_SYS",
  "BLOOD_PRESSURE_DIA",
  // Mood is now an OUTCOME channel too, not only a behaviour.
  // The discovery loop skips the MOOD→MOOD self-pair (`b.key === o.key`), so
  // promoting it lets the FDR scan surface "behaviour today → next-day mood"
  // relations (e.g. more daylight today → better mood tomorrow) in addition
  // to the existing "mood today → next-day outcome" direction. BH-FDR
  // already controls the larger pair family this opens up.
  "MOOD",
  // Symptom severity as an OUTCOME: the flagship
  // "adherence dip today → symptom flare tomorrow" link (compliance behaviour →
  // symptom outcome). The same-family guard skips the symptom→symptom self-lag;
  // BH-FDR controls the wider family the dual-role channel opens up.
  SYMPTOM_SEVERITY_CHANNEL_KEY,
  // Wrist temperature is a credible future OUTCOME channel (near-daily, so
  // n ≥ 20 is reachable; "did a hard workout / late alcohol raise next-night
  // temperature?"), but it is deliberately NOT a channel yet: it is
  // privacy-sensitive and deviation-framed, and folding it into the FDR
  // matrix risks surfacing a cycle-phase correlation that strays into
  // reproductive inference. Held pending a deliberate privacy review —
  // documented here so the omission is intentional, not a gap (same posture
  // as the medication-compliance omission above).
] as const;
