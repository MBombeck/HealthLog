/**
 * v1.4.25 — per-user, per-metric-class source priority. When more
 * than one ingest source ships the same metric for the same day, the
 * analytics aggregator consults this map to pick ONE canonical source
 * per day (so cumulative metrics like steps don't double-count) or to
 * pick a "display preferred" source (for point measurements like weight
 * or BP — every source's row stays in the DB as an audit trail).
 *
 * Persisted as `User.sourcePriorityJson` (nullable Jsonb). Null = use
 * `DEFAULT_SOURCE_PRIORITY` verbatim.
 *
 * v1.4.25 — two-axis extension. The original shape carried a
 * per-metric ladder at the top level (e.g. `weight: ["WITHINGS", …]`).
 * W8c adds two optional containers ON TOP of that:
 *   - `metricPriority`     — the per-metric ladder, identical in shape
 *                            to the top-level keys but nested. The
 *                            nested form is canonical going forward;
 *                            the flat form is kept as a backward-compat
 *                            shim (no migration / no UI for it).
 *   - `deviceTypePriority` — within a source, which device wins. Keyed
 *                            by metric type with an optional `default`
 *                            ladder that covers metrics where the user
 *                            hasn't set a per-metric override.
 *
 * Both keys are optional. `parseSourcePriority()` merges everything onto
 * `DEFAULT_SOURCE_PRIORITY` plus an empty two-axis state so the call
 * site never has to think about which keys exist.
 */
import { z } from "zod/v4";

import {
  measurementSourceEnum,
  measurementTypeEnum,
} from "@/lib/validations/measurement";
import { ownValue } from "@/lib/own-key";

// v1.4.25 — `annotate` from `@/lib/logging/context` was the
// canonical breadcrumb for a parse failure, but the helper pulls
// `node:async_hooks` via `AsyncLocalStorage`. Any client component that
// reaches for a type-only export here (e.g.
// `src/components/settings/sources-section.tsx` importing
// `DEFAULT_SOURCE_PRIORITY`) used to drag `node:async_hooks` into the
// browser bundle and break the Turbopack build. The parser stays in the
// shared module — splitting it out would ripple through every callsite —
// so the breadcrumb path now goes through a runtime-resolved callback.
// The server logging module registers the real `annotate` on first import
// (via `registerSourcePriorityParseObserver`); the browser leaves it as
// the no-op default and never traces `node:async_hooks`.
type ParseFailureObserver = (entry: { meta: Record<string, unknown> }) => void;
let parseFailureObserver: ParseFailureObserver = () => {};

/**
 * Server-side opt-in for the parse-failure breadcrumb. Called once from
 * `@/lib/logging/context` so a buggy schema-tightening that silently
 * wipes a saved ladder still surfaces in ops dashboards. The client
 * bundle never imports the logging module, so the observer stays the
 * no-op default in the browser.
 */
export function registerSourcePriorityParseObserver(
  observer: ParseFailureObserver,
): void {
  parseFailureObserver = observer;
}

/**
 * Device-type tag attached to a `Measurement` row. Mirrors
 * open-wearables (`watch | band | ring | phone | scale | other`) plus
 * an explicit `unknown` slot for legacy rows where the iOS app or
 * Withings webhook never told us which device produced the sample.
 *
 * Stored on `Measurement.deviceType` (nullable). NULL is treated as
 * `unknown` by `pickCanonicalSource()` — it falls through to the
 * source-only axis when no device-type override applies.
 */
export const deviceTypeEnum = z.enum([
  "watch",
  "band",
  "ring",
  "phone",
  "scale",
  "other",
  "unknown",
]);

export type DeviceType = z.infer<typeof deviceTypeEnum>;

/**
 * Per-metric source ladder. Same shape as the v1.4.25 top-level
 * keys; lifted into a nested object so the schema has room for the new
 * `deviceTypePriority` sibling without clobbering the metric keys.
 *
 * The cap is the number of `MeasurementSource` values: a ladder may rank
 * every source once, and no more. A fixed 8 stopped fitting once the
 * longest default ladders reached eight entries and a ninth source
 * (Health Connect, v1.42) had to be sortable into them.
 */
const metricSourceLadder = z
  .array(measurementSourceEnum)
  .max(measurementSourceEnum.options.length);

/**
 * Metric-class keys carried by `SourcePriority`. Listed once here so
 * the Settings UI, the aggregator helper, and the tests all read from
 * the same place — a future addition (Apple Health workouts in v1.5)
 * shows up everywhere by extending one constant.
 */
export const SOURCE_PRIORITY_METRIC_KEYS = [
  "steps",
  "activeEnergy",
  "walkingRunningDistance",
  "flightsClimbed",
  "sleep",
  "weight",
  "bloodPressure",
  "pulse",
  "bodyFat",
  "bodyTemperature",
  "spo2",
  "hrv",
  "restingHeartRate",
  "vo2Max",
  // v1.11.0 — WHOOP-overlapping metric classes that had no key before. The
  // E-slice cross-source picker resolves WHOOP vs Apple vs Withings for
  // these the same way it does the existing keys. (`sleep`, `hrv`, `spo2`,
  // `restingHeartRate`, `weight` already exist.)
  "skinTemperature",
  "respiratoryRate",
  // v1.11.0 — native-vs-derived recovery. WHOOP ships a device-native
  // Recovery; HealthLog computes its own COMPUTED proxy. Both persist as
  // `RECOVERY_SCORE` rows distinguished by source — this ladder lets the
  // same picker resolve native-above-proxy without a second engine.
  "recovery",
  // v1.18.10 — native-vs-derived stress. HealthLog computes a COMPUTED
  // HRV-derived `STRESS_SCORE` proxy; a device-native producer (Oura
  // `daily_stress`) is the deferred second source. Laddering it now makes the
  // picker deterministic the instant a second producer is enabled, instead of
  // collapsing to the alphabetical rank-90 tiebreak. Single-producer today,
  // so the ladder is a no-op until the second producer lands.
  "stress",
  // v1.25.0 — native-vs-computed SLEEP DEBT. HealthLog computes a COMPUTED
  // rolling-balance debt off the canonical nights; WHOOP reports its own.
  // The ladder keeps the choice between them deterministic and the user's.
  "sleepDebt",
  // v1.42 (#1110) — RMSSD HRV as its own class. WHOOP, Oura and Polar report
  // RMSSD natively, Apple Health relays it from third-party apps; SDNN keeps
  // the `hrv` ladder, since the two measures are not interchangeable.
  "hrvRmssd",
  // Garmin's own day scores and the training figures a bridge pushes. Each
  // type has two producers in practice: the Garmin sync (or nobody, for the
  // training figures) and a person's own writes through an ingest token, a
  // hand entry or MCP. The ladders keep the pick deterministic.
  "bodyBattery",
  "stressLevel",
  "trainingReadiness",
  "acuteTrainingLoad",
  // The four figures of a sleep apnea device. A night can be typed in, sent
  // by the person's own script and read from a file; it counts once.
  "sleepApnea",
] as const;

export type SourcePriorityMetricKey =
  (typeof SOURCE_PRIORITY_METRIC_KEYS)[number];

// v1.4.27 — derive the metric-priority schema shape
// from `SOURCE_PRIORITY_METRIC_KEYS` so the schema and the enum cannot
// drift. Adding a new metric class is now a single-line constant edit
// instead of a two-place change that the lint chain doesn't enforce.
const metricPriorityShape: Record<
  SourcePriorityMetricKey,
  typeof metricSourceLadder
> = Object.fromEntries(
  SOURCE_PRIORITY_METRIC_KEYS.map((key) => [key, metricSourceLadder]),
) as Record<SourcePriorityMetricKey, typeof metricSourceLadder>;

const metricPriorityObjectSchema = z.object(metricPriorityShape).partial();

/**
 * v1.4.25 — device-type ladder per metric class. Walked by
 * `pickCanonicalSource()` AFTER the source axis has narrowed the
 * candidate row down to the winning source.
 *
 * Two-level lookup:
 *   - `deviceTypePriority[metric]` — per-metric override (wins).
 *   - `deviceTypePriority.default` — global fallback (used when the
 *                                    metric has no per-key entry).
 *
 * Cap mirrors the source ladder (8 entries) and is generous; the enum
 * itself has 7 slots.
 */
const deviceTypeLadder = z.array(deviceTypeEnum).max(8);

const deviceTypePrioritySchema = z
  .object({
    // Global fallback applied when no per-metric override exists.
    default: deviceTypeLadder,
    // Per-metric overrides — keyed by MeasurementType enum value so
    // iOS-emitted device-type tags survive a future per-metric tweak
    // without schema churn.
  })
  .catchall(deviceTypeLadder)
  // `partial()` so callers can supply only `default`, only an override,
  // or omit the key entirely.
  .partial();

/**
 * Top-level schema. Flat metric keys (W5e shape) sit alongside the new
 * `metricPriority` + `deviceTypePriority` containers. The flat shape is
 * a backward-compat alias — when both exist, `metricPriority` wins.
 */
export const sourcePrioritySchema = z
  .object({
    // ── v1.4.25 flat shape (backward-compat) ──
    // v1.4.27 — derived from the shared metric-priority shape so the
    // flat keys cannot drift from the nested `metricPriority` schema.
    ...metricPriorityShape,
    // ── v1.4.25 additions ──
    metricPriority: metricPriorityObjectSchema,
    deviceTypePriority: deviceTypePrioritySchema,
  })
  .partial();

export type SourcePriority = z.infer<typeof sourcePrioritySchema>;
export type MetricPriority = z.infer<typeof metricPriorityObjectSchema>;
export type DeviceTypePriority = z.infer<typeof deviceTypePrioritySchema>;

/**
 * maintainer-directive 2026-05-14 defaults:
 *   - Cumulative metrics (steps, activeEnergy, walkingRunningDistance,
 *     flightsClimbed): APPLE_HEALTH > WITHINGS > MANUAL. iOS HealthKit
 *     aggregates ScanWatch + iPhone sensors into a single canonical
 *     stream, so when the iOS passthrough lands in v1.5 it's the most
 *     complete source for cumulative metrics.
 *   - Sleep + HRV + RHR: APPLE_HEALTH > WITHINGS. HealthKit has higher
 *     resolution (per-minute samples) than Withings' nightly summary.
 *   - Point measurements (weight, BP, pulse, body-fat, body-temp,
 *     SpO2, VO2 max): WITHINGS > APPLE_HEALTH > MANUAL. Withings
 *     devices are the primary sensor (scale, BPM cuff, ScanWatch
 *     pulse-ox, Thermo). Apple Health is second-hand (HealthKit
 *     receives the same reading via Withings' Health Mate iOS app).
 */
// v1.43.11 — the sources that had no place on any ladder. A source a ladder
// does not name ranks 90, below everything it does, so a typed weight from a
// Telegram reminder lost its day to a WHOOP strap's estimate, and a Health
// Connect day lost to every other source. Health Connect is the Android
// counterpart of the HealthKit relay and sits right after APPLE_HEALTH on
// the ladders for what it imports; the readings a person enters or bridges
// themselves (EXTERNAL: their own hardware's uploader, MCP: an assistant
// writing on their word, TELEGRAM: a reply to a reminder) sit right after
// MANUAL, in the alphabetical order they already broke ties in. Relative to
// each other the existing sources keep their order.
export const DEFAULT_SOURCE_PRIORITY: Required<MetricPriority> = {
  // v1.12.0 — Fitbit/Pixel rides below Apple Health for cumulative metrics:
  // HealthKit still aggregates the broadest device set, and a Fitbit-only
  // self-hoster has no Apple stream to compete with anyway.
  // v1.17.0 — Oura + Polar both write `ACTIVITY_STEPS` + `ACTIVE_ENERGY_BURNED`;
  // they rank below the phone-aggregated Apple Health (which sees all-day
  // steps) but as legitimate sources above MANUAL, so an Oura/Polar-only day
  // is not dropped when another source coexists.
  // v1.26.0 — Google Health surfaces Fitbit/Pixel/Wear OS device data (the
  // successor API to the classic Fitbit Web API); it rides in the same
  // wrist-wearable class as FITBIT and ranks immediately below it in every
  // device ladder, above OURA/POLAR and MANUAL.
  // v1.28.x — the `steps` ladder is also the ladder the cross-source WORKOUT
  // picker (`pickCanonicalWorkoutRows`) resolves against. STRAVA slots below the
  // device-native wearables and above MANUAL so an Apple-Watch + Strava twin of
  // the same run collapses onto the richer device row, while a Strava-only run
  // still survives.
  // Garmin (Personal API) is a worn watch in the same class as the
  // Fitbit / Google Health wearables and ranks right after them on every
  // ladder it writes to, above the rings and straps that follow. On weight
  // and body fat it sits with the scale-fed sources, since a Garmin Index
  // scale reports there; below WITHINGS and the HealthKit relay. It writes
  // no SDNN, so the `hrv` ladder does not name it; its overnight HRV is
  // RMSSD and ranks on `hrvRmssd`.
  // WHOOP writes a cycle's step total and stands last. This ladder also
  // orders workout twins, where WHOOP was unnamed and so already ranked
  // behind every source here; naming it at the end keeps that order to the
  // row, and its steps count on the days no other source delivered any.
  steps: [
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "WITHINGS",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "STRAVA",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
    "WHOOP",
  ],
  activeEnergy: [
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "WITHINGS",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
  ],
  walkingRunningDistance: [
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "WITHINGS",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
  ],
  flightsClimbed: [
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "WITHINGS",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
  ],
  // v1.11.0 — WHOOP leads the recovery-input ladders (sleep / HRV / RHR):
  // a worn-all-night strap has higher-resolution overnight sampling than
  // the iPhone-relayed HealthKit summary or the Withings nightly summary.
  // v1.12.0 — Fitbit is a wrist wearable in the same class as WHOOP but with
  // a lower-fidelity nightly estimate, so it ranks just below it.
  // v1.17.0 — Polar + Oura are worn wearables in the same overnight-sampling
  // class as WHOOP/Fitbit; they rank below the established straps but above
  // the iPhone-relayed HealthKit summary and the Withings nightly summary.
  // Health Connect is named on every ladder whose readings it writes (sleep
  // and pulse were missing): a source a ladder does not name ranks below
  // every source it does, and the settings editor cannot list it.
  // `health-connect-ladder-coverage.test.ts` derives the set from the mapper.
  // EXTERNAL (a measurement token: a bridge, an uploader) closes these
  // ladders too (#1940): unnamed, a bridge's sleep could not be ranked above a
  // device's and only won the nights nobody else recorded. At the end it keeps
  // the place it had while unnamed. `external-ladder-coverage.test.ts` holds
  // every ladder a measurement type reaches to it.
  sleep: [
    "WHOOP",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "WITHINGS",
    "EXTERNAL",
  ],
  hrv: [
    "WHOOP",
    "FITBIT",
    "GOOGLE_HEALTH",
    "OURA",
    "POLAR",
    "APPLE_HEALTH",
    "WITHINGS",
    "EXTERNAL",
  ],
  restingHeartRate: [
    "WHOOP",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "WITHINGS",
    "EXTERNAL",
  ],
  // A real scale beats a strap's body-measurement estimate for weight.
  weight: [
    "WITHINGS",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "GARMIN",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
    "WHOOP",
    "FITBIT",
    "GOOGLE_HEALTH",
  ],
  bloodPressure: [
    "WITHINGS",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
  ],
  // v1.17.0 — continuous optical-HR wearables (Fitbit / Polar / Oura) rank
  // above a hand-typed MANUAL pulse; the device-source order matches the
  // rhr / hrv ladders (FITBIT > OURA > POLAR). Withings BPM cuff + the
  // HealthKit relay stay the primary point-measurement sources. Garmin's
  // heart rate through the day ranks with the other watches, after Google
  // Health, as on the resting-HR and SpO2 ladders.
  pulse: [
    "WITHINGS",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
  ],
  bodyFat: [
    "WITHINGS",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "GARMIN",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
    "FITBIT",
    "GOOGLE_HEALTH",
  ],
  bodyTemperature: [
    "WITHINGS",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
    "FITBIT",
    "GOOGLE_HEALTH",
  ],
  // Withings ScanWatch pulse-ox is the primary SpO2 sensor; WHOOP second,
  // Fitbit third, Oura's ring fourth. v1.17.1 — Polar Elixir pulse-ox slots
  // below the established straps and above the iPhone-relay / manual sources.
  spo2: [
    "WITHINGS",
    "WHOOP",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
  ],
  vo2Max: [
    "WITHINGS",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "FITBIT",
    "GOOGLE_HEALTH",
    "OURA",
    "MANUAL",
    "EXTERNAL",
    "MCP",
    "TELEGRAM",
  ],
  // v1.11.0 — new WHOOP-overlapping keys. ScanWatch dermal reading is the
  // primary skin-temperature sensor; WHOOP's strap is second, Fitbit third,
  // Oura's ring fourth.
  // GOOGLE_HEALTH intentionally absent — it produces no skin-temperature row for
  // v1 (Google surfaces a nightly signed deviation, not an absolute reading).
  skinTemperature: [
    "WITHINGS",
    "WHOOP",
    "FITBIT",
    "OURA",
    "APPLE_HEALTH",
    "EXTERNAL",
  ],
  respiratoryRate: [
    "WHOOP",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "WITHINGS",
    "EXTERNAL",
  ],
  // v1.11.0 — native-vs-derived recovery. WHOOP's device-native Recovery
  // outranks HealthLog's COMPUTED proxy when both exist; the proxy is the
  // fallback for users without a strap. v1.17.0 — Oura readiness + Polar
  // nightly recovery slot below WHOOP and above the computed proxy.
  recovery: ["WHOOP", "OURA", "POLAR", "COMPUTED"],
  // v1.18.10 — native-vs-derived stress. Oura's device-native
  // `daily_stress` (the deferred second producer) outranks HealthLog's
  // COMPUTED HRV-derived proxy; the proxy is the fallback for users without a
  // device-native stress signal. Single-producer today.
  stress: ["OURA", "COMPUTED"],
  // v1.25.0 — native-vs-computed sleep debt. A device-native sleep debt
  // (WHOOP's, stored as `SLEEP_DEBT`) outranks HealthLog's COMPUTED
  // rolling-balance debt; the COMPUTED engine is the fallback for a user
  // without one. Mirrors the recovery ladder's native-above-computed ordering.
  sleepDebt: ["WHOOP", "OURA", "POLAR", "COMPUTED"],
  // v1.42 (#1110) — the straps and rings that measure RMSSD overnight lead;
  // the HealthKit relay of a third-party reading is the fallback. Fitbit and
  // Google Health report RMSSD too and take the places they hold on the SDNN
  // ladder they used to be filed under.
  hrvRmssd: [
    "WHOOP",
    "FITBIT",
    "GOOGLE_HEALTH",
    "GARMIN",
    "OURA",
    "POLAR",
    "APPLE_HEALTH",
    "HEALTH_CONNECT",
    "EXTERNAL",
  ],
  // The device's own figure leads; what a person types, bridges or has an
  // assistant write is the fallback, in the order the hand-entered sources
  // hold on every other ladder (MANUAL, then EXTERNAL, MCP, TELEGRAM).
  bodyBattery: ["GARMIN", "MANUAL", "EXTERNAL", "MCP", "TELEGRAM"],
  stressLevel: ["GARMIN", "MANUAL", "EXTERNAL", "MCP", "TELEGRAM"],
  // No provider sync writes these; a bridge (EXTERNAL) is the usual
  // producer, and a hand-typed correction outranks it like everywhere else.
  trainingReadiness: ["MANUAL", "EXTERNAL", "MCP", "TELEGRAM"],
  acuteTrainingLoad: ["MANUAL", "EXTERNAL", "MCP", "TELEGRAM"],
  // The hand entry says what the person means the night to hold; the script
  // brings it every morning, a file now and then.
  sleepApnea: ["MANUAL", "EXTERNAL", "MCP", "TELEGRAM", "IMPORT"],
};

/**
 * v1.4.25 — default device-type ladder. Open-wearables' research
 * recommendation: watch first (highest fidelity for cumulative + HR
 * metrics), then ring/band (wrist-adjacent), then phone (fallback
 * cumulative when wearables are off-wrist), then scale (only writes
 * weight/body comp anyway), then catch-all `other` / `unknown`.
 *
 * Note: the picker treats a row with `deviceType = null` as `unknown`
 * — legacy Withings rows (pre-v1.4.25) fall to the bottom of the
 * ladder but never get filtered out, because the source-axis pick
 * already narrowed to one source.
 */
export const DEFAULT_DEVICE_TYPE_PRIORITY: readonly DeviceType[] = [
  "watch",
  "ring",
  "band",
  "phone",
  "scale",
  "other",
  "unknown",
];

/**
 * Fully-resolved shape returned by `parseSourcePriority`. The flat
 * per-metric ladder is always populated (defaulted); the two-axis
 * containers default to empty objects so call sites can read
 * `resolved.metricPriority.weight` etc. without an `undefined` guard.
 */
export interface ResolvedSourcePriority extends Required<MetricPriority> {
  /**
   * Canonical per-metric ladder. Merged from `metricPriority` (W8c
   * nested shape) over the flat top-level keys (W5e shape) over
   * `DEFAULT_SOURCE_PRIORITY`. Always populated for every metric.
   */
  metricPriority: Required<MetricPriority>;
  /**
   * Per-metric device-type override + a global fallback ladder. Both
   * keys default to the empty state (no overrides) so the picker uses
   * `DEFAULT_DEVICE_TYPE_PRIORITY` as the implicit fallback.
   */
  deviceTypePriority: DeviceTypePriority;
}

/**
 * Resolve the persisted Json blob into a fully-defaulted priority map.
 * Missing keys fall back to `DEFAULT_SOURCE_PRIORITY` — the UI never
 * has to think about which keys exist, and a future schema addition
 * (a new metric class) carries its default automatically until the
 * user edits the field.
 *
 * Merge order (high → low):
 *   1. `raw.metricPriority` (W8c nested shape; canonical going forward)
 *   2. `raw` top-level flat keys (W5e backward-compat)
 *   3. `DEFAULT_SOURCE_PRIORITY`
 */
export function parseSourcePriority(raw: unknown): ResolvedSourcePriority {
  if (raw == null) return buildResolved({}, {}, {});

  const parsed = sourcePrioritySchema.safeParse(raw);
  if (!parsed.success) {
    // v1.4.25 — emit a wide-event tag so a future
    // schema-tightening regression that silently nukes a user's saved
    // ladder surfaces in ops dashboards rather than as a "why did my
    // priorities reset?" user report. `annotate()` is a no-op outside a
    // request context, so the static settings-page render and tests
    // remain side-effect-free.
    parseFailureObserver({
      meta: {
        sourcePriority: {
          parse: "failed",
          issueCount: parsed.error.issues.length,
          firstIssuePath: parsed.error.issues[0]?.path.join(".") ?? null,
        },
      },
    });
    return buildResolved({}, {}, {});
  }

  // Pull the W5e flat per-metric ladder off the top level. Drop the
  // two W8c container keys so the rest of the object is just the flat
  // metric ladder we can spread without TS complaining.
  const {
    metricPriority: nested,
    deviceTypePriority,
    ...flatMetricLadder
  } = parsed.data;
  return buildResolved(
    flatMetricLadder,
    nested ?? {},
    deviceTypePriority ?? {},
  );
}

function buildResolved(
  flat: Partial<MetricPriority>,
  nested: Partial<MetricPriority>,
  deviceTypePriority: DeviceTypePriority,
): ResolvedSourcePriority {
  // Merge: defaults < flat < nested.
  const replaced: Required<MetricPriority> = {
    ...DEFAULT_SOURCE_PRIORITY,
    ...flat,
    ...nested,
  };
  // v1.16.11 — reconcile every stored ladder against the metric's
  // default ladder. A stored ladder used to REPLACE the default
  // wholesale, so a source integrated after the user last saved
  // (WHOOP on a pre-v1.11 sleep ladder, Fitbit on pre-v1.12 ones)
  // never surfaced again. The user's own order stays; a source it lacks goes
  // right behind the last one that outranks it by default, so a new device
  // does not rank behind hand entries. One that nothing outranks goes to the
  // end, never above the source the user put first.
  const merged = {} as Required<MetricPriority>;
  for (const key of Object.keys(replaced) as (keyof MetricPriority)[]) {
    // First occurrence wins on duplicates — a duplicate-laden ladder
    // written through the API directly would otherwise grow past the
    // schema's 8-entry cap once the settings page echoes the resolved
    // shape back through PUT.
    const ladder = [...new Set(replaced[key])];
    const defaults = DEFAULT_SOURCE_PRIORITY[key];
    const last: typeof ladder = [];
    defaults.forEach((source, i) => {
      if (ladder.includes(source)) return;
      const after = Math.max(
        ...defaults.slice(0, i).map((s) => ladder.indexOf(s)),
        -1,
      );
      if (after >= 0) ladder.splice(after + 1, 0, source);
      else last.push(source);
    });
    merged[key] = [...ladder, ...last];
  }
  const resolved: ResolvedSourcePriority = {
    ...merged,
    metricPriority: merged,
    deviceTypePriority,
  };
  // v1.4.25 — deep-freeze the resolved blob so
  // a caller who mutates `resolved.metricPriority.weight = …` after
  // parseSourcePriority() returns trips at runtime instead of silently
  // desyncing the two views (the top-level flat keys share their backing
  // object with `metricPriority`). Freezing the leaves keeps the contract
  // immutable end-to-end without copying the source ladders.
  for (const ladder of Object.values(merged)) {
    Object.freeze(ladder);
  }
  for (const ladder of Object.values(deviceTypePriority)) {
    if (ladder) Object.freeze(ladder);
  }
  Object.freeze(merged);
  Object.freeze(deviceTypePriority);
  Object.freeze(resolved);
  return resolved;
}

/** What a save keeps of the filled-in shape a client sends: what it changed. */
export function changedSourcePriority(
  input: z.infer<typeof sourcePrioritySchema>,
): z.infer<typeof sourcePrioritySchema> {
  const { metricPriority = {}, deviceTypePriority, ...flat } = input;
  const changed = (ladders: Partial<MetricPriority>, over = {}) =>
    Object.fromEntries(
      Object.entries(ladders).filter(([key, ladder]) => {
        const usual = DEFAULT_SOURCE_PRIORITY[key as keyof MetricPriority];
        return !Object.hasOwn(over, key) && ladder?.join() !== usual.join();
      }),
    );
  const nested = changed(metricPriority);
  const devices = Object.keys(deviceTypePriority ?? {}).length > 0;
  return {
    ...changed(flat, metricPriority),
    ...(Object.keys(nested).length > 0 && { metricPriority: nested }),
    ...(devices && { deviceTypePriority }),
  };
}

/**
 * The sources a sleep-debt figure can come from: the COMPUTED engine, which
 * always has one, and the devices whose own debt is stored as `SLEEP_DEBT`.
 * A device added here needs its mapper to write that type.
 */
export const SLEEP_DEBT_SUPPLIERS: ReadonlySet<
  z.infer<typeof measurementSourceEnum>
> = new Set(["WHOOP", "COMPUTED"]);

/**
 * The source of a user's sleep-debt figure: the first source on their
 * `sleepDebt` ladder that supplies one right now. `available` names the
 * devices with a current reading; COMPUTED is always available, so a user
 * whose ladder puts it first keeps HealthLog's own balance, and one without a
 * current device reading falls back to it.
 */
export function resolveSleepDebtSource(
  resolved: ResolvedSourcePriority,
  available: ReadonlySet<z.infer<typeof measurementSourceEnum>> = new Set(),
): z.infer<typeof measurementSourceEnum> {
  for (const source of resolved.metricPriority.sleepDebt) {
    if (!SLEEP_DEBT_SUPPLIERS.has(source)) continue;
    if (source === "COMPUTED" || available.has(source)) return source;
  }
  return "COMPUTED";
}

/**
 * v1.4.25 — runtime device-type checker for ingest paths. Returns
 * a `DeviceType` for any input the iOS app or Withings webhook might
 * supply; falls back to `"unknown"` when the value isn't part of the
 * canonical enum. Keeps the picker on the happy path even when a
 * legacy row has `deviceType = null` or a typoed value.
 */
export function normalizeDeviceType(raw: unknown): DeviceType {
  const parsed = deviceTypeEnum.safeParse(raw);
  return parsed.success ? parsed.data : "unknown";
}

/**
 * Convenience: walk the metric-key list and return the source ladder
 * for one metric. Centralised so the picker, the UI, and tests share
 * one path; future axis additions slot in here.
 */
export function getSourceLadder(
  resolved: ResolvedSourcePriority,
  metricKey: SourcePriorityMetricKey,
): readonly z.infer<typeof measurementSourceEnum>[] {
  return resolved.metricPriority[metricKey];
}

/**
 * v1.4.25 — resolve the device-type ladder for a given metric.
 * Lookup order:
 *   1. `deviceTypePriority[metricType]` — per-metric override.
 *   2. `deviceTypePriority.default`     — global fallback the user set.
 *   3. `DEFAULT_DEVICE_TYPE_PRIORITY`   — the constant ladder.
 *
 * The metric key is a `MeasurementType` enum value (e.g. `"WEIGHT"`),
 * not the `SourcePriorityMetricKey` (e.g. `"weight"`), because the
 * iOS-emitted `deviceType` field on `Measurement` is tagged per
 * `MeasurementType` row, not per `SourcePriorityMetricKey` aggregation
 * bucket. The Settings UI translates between the two.
 */
export function getDeviceTypeLadder(
  resolved: ResolvedSourcePriority,
  metricType: z.infer<typeof measurementTypeEnum> | string,
): readonly DeviceType[] {
  const override = ownValue(resolved.deviceTypePriority, metricType);
  if (override && override.length > 0) return override;
  const fallback = resolved.deviceTypePriority.default;
  if (fallback && fallback.length > 0) return fallback;
  return DEFAULT_DEVICE_TYPE_PRIORITY;
}
