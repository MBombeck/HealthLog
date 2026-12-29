/**
 * OpenAPI route table — workouts list/detail/batch.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`.
 * Schemas come from `src/lib/validations/*` where shared with the
 * runtime request parsing, so the wire contract stays single-source.
 */
import { z } from "zod/v4";
import type { ZodOpenApiObject } from "zod-openapi";
import {
  MODULE_DISABLED_DESCRIPTION,
  createBatchWorkoutSchema,
  dataEnvelope,
  errorEnvelope,
  gzipBodyParameter,
  gzipBodyResponses,
  idempotencyKeyParameter,
  idempotentWrite,
  measurementSourceEnum,
  moduleDisabledResponse,
  recordRefusal,
  stdResponses,
} from "./shared";
import { finalReasonsHeader } from "./final-reasons";
import { aiCapabilityState } from "./profile";
import { isoDateTime } from "@/lib/validations/datetime";

// v1.4.25 — typed workout batch ingest response envelope. Mirrors
// the measurements batch shape but reports the `workouts` count rather
// than the entries count. `skipped` carries the entries the server
// refused: an unusable external id, or a workout the person deleted. A
// `samples` array or a `route` that failed validation refuses nothing: it is
// left out and named in the entry's `omitted`.
//
// `enriched` says the entry matched a stored workout that lacked the
// heart-rate series or the GPS track it carried, and that part was
// attached. No workout row was inserted, so such an entry also counts
// towards `duplicates`. That rule is part of the published contract,
// not just a note here: it rides the field descriptions below, because
// a client summing the counters has to know which bucket an
// enrichment lands in.
const workoutBatchEntryResult = z
  .object({
    index: z.number().int().nonnegative(),
    status: z
      .enum(["inserted", "duplicate", "enriched", "updated", "skipped"])
      .describe(
        '`inserted`: a new workout row. `duplicate`: the workout was already stored and nothing was written; with `reason: "unwritable"` it is not stored, see `X-HealthLog-Final-Reasons`. From v1.48.2 to v1.48.x also an `APPLE_HEALTH` workout whose externalId was deleted through `DELETE /api/workouts/by-external-ids`; since v1.49.0 such a re-post is written again (`inserted`): one the phone posts again is back in Apple Health. A workout the person deleted in HealthLog is the other case: since v1.51.0 its re-post answers `skipped` with `reason: "deleted_in_healthlog"`. `enriched`: the workout was already stored and the heart-rate series, GPS track or (since v1.51.0) `heartRateZones` this entry carried, one or several, were attached because the stored workout had none; no workout row was inserted, and the entry also counts towards the top-level `duplicates`. A track is attached only while the account keeps tracks (`storeWorkoutRoutes`), and when the stored workout had no elevation, the climb derived from the attached track fills `elevationM`; no other column of the workout row is written. `updated` (since v1.40.0): a workout entered by hand (`source: MANUAL`, `externalId` starting `manual:`) was sent again with different values and the stored row now carries them; no row was inserted, so it also counts towards `duplicates`. `skipped`: the server refused the entry, see `reason`.',
      ),
    reason: z
      .string()
      .optional()
      .describe(
        "On a `skipped` entry, why it was refused: `unstable_external_id` for an id that does not survive a client restart, `deleted_in_healthlog` for a workout the person deleted in HealthLog (a resend of it is dropped for good), `unwritable` for one the database refused. Beside any other status (since v1.51.0), why a part of the workout was left out: `invalid_samples` for the heart-rate series, `invalid_route` for the GPS track, `invalid_heart_rate_zones` for `heartRateZones`; the workout itself is settled as the status says, and with several parts left out this is the first of `omitted`. `unwritable` beside `updated` or `enriched`: a hand-entered workout was sent with other values and a part it lacked, and the database refused one of the two; the status names the one that was stored. Up to v1.50.x an entry with an invalid series was `skipped` with `invalid_samples`, and one with an invalid track failed the whole batch.",
      ),
    workoutStored: z
      .boolean()
      .optional()
      .describe(
        'Since v1.51.0, only with `reason: "unwritable"` on a `skipped` entry, or on the `duplicate` an older iPhone app hears for it (`X-HealthLog-Final-Reasons`); absent on every other entry. `true`: a workout is stored under this `externalId` and source, and only what this entry would have added or changed was refused. `false`: no workout is stored under it. Read after the batch was written, so a workout another entry or request stored in the meantime counts.',
      ),
    omitted: z
      .array(z.enum(["samples", "route", "heartRateZones"]))
      .optional()
      .describe(
        "Since v1.51.0: the parts of this entry that failed validation and were left out, each as a whole; absent when none were. What is stored of them stays. Sent again under the same `externalId` with a part that can be read, a workout that has none takes it (`enriched`); without an `externalId` the resend is stored as a second workout. Only this route and the Health Connect batch name omitted parts; the FIT import does not. When another entry of the batch is the same workout, the stored one takes the valid part from it.",
      ),
  })
  .meta({ id: "WorkoutBatchEntryResult" });

const workoutBatchResponse = z
  .object({
    processed: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Entries in the request. Equals `inserted + duplicates + skipped.length`.",
      ),
    inserted: z
      .number()
      .int()
      .nonnegative()
      .describe("Workout rows this request wrote."),
    duplicates: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Entries that wrote no workout row because the workout was already stored. The top-level counters count workout rows, so an entry reported as `enriched` counts here as well even though its heart-rate series or GPS track was attached.",
      ),
    skipped: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        reason: z.string(),
      }),
    ),
    entries: z.array(workoutBatchEntryResult),
  })
  .meta({ id: "WorkoutBatchResponse" });

// v1.4.32 — workout list / detail wire shape. The field names follow
// the iOS handoff contract (`distanceM` + `activeEnergyKcal`) rather
// than the Prisma column names so iOS and web consumers share one
// JSON envelope.
const workoutListEntry = z
  .object({
    id: z.string(),
    // v1.37.19 — these four are nullable to match the DTO (list-read.ts
    // passes them through from nullable columns): an externally-synced
    // session can arrive without a sport type or timing. Declaring them
    // non-null was a strict-decoder bomb for the Swift client.
    sportType: z.string().nullable(),
    startedAt: isoDateTime().nullable(),
    endedAt: isoDateTime().nullable(),
    durationSec: z.number().int().nonnegative().nullable(),
    distanceM: z.number().nullable(),
    activeEnergyKcal: z.number().nullable(),
    avgHr: z.number().int().nullable(),
    maxHr: z.number().int().nullable(),
    source: measurementSourceEnum,
    externalId: z.string().nullable(),
    // #67 list glyphs — flags which sessions open into a rich detail.
    hasRoute: z.boolean(),
    hasHrSeries: z.boolean(),
  })
  .meta({ id: "WorkoutListEntry" });

const trainingLoadPoint = z.object({
  day: z.string(),
  ctl: z.number(),
  atl: z.number(),
  tsb: z.number(),
  rated: z
    .boolean()
    .describe(
      "False for a day that could not be rated: no stored impulse and no activity data (steps, heart rate, active energy), or a workout that was never scored. The averages held through it rather than counting it as rest. A day with activity data and no workout is rest (impulse 0).",
    ),
});

const trainingLoad = z
  .union([
    z.object({
      status: z.literal("ok"),
      asOf: z
        .string()
        .describe(
          "The last rated UTC day, at most yesterday; the figures are those of this day. The series runs on to yesterday, so a later stretch without data shows as unrated days.",
        ),
      ctl: z.number().describe("Fitness: 42-day exponentially weighted TRIMP."),
      atl: z.number().describe("Fatigue: 7-day exponentially weighted TRIMP."),
      tsb: z.number().describe("Form: fitness minus fatigue at `asOf`."),
      daysCovered: z.number().int(),
      trainingDays: z.number().int(),
      recentRatedDays: z
        .number()
        .int()
        .describe(
          "Rated days of the trailing `recentDays` (42 up to yesterday, or fewer when covered less): a stored impulse, or activity data without a workout.",
        ),
      recentDays: z.number().int(),
      warmingUp: z
        .boolean()
        .describe("True below 42 covered days: both averages start at zero."),
      series: z
        .array(trainingLoadPoint)
        .describe(
          "The trailing 90 days, oldest first; `tsb` is form going into the day.",
        ),
    }),
    z.object({
      status: z.literal("insufficient"),
      reason: z.enum(["no_impulse_history", "too_little_history"]),
      daysCovered: z.number().int(),
      trainingDays: z.number().int(),
    }),
  ])
  .meta({
    id: "WorkoutTrainingLoad",
    description:
      "v1.44 — the fitness-fatigue model over the stored daily heart-rate training impulse (Banister TRIMP; a day with activity data but no training is 0, a day with no data or an unscored workout is not rated and the averages hold through it). Needs 28 days and three training days. TRIMP units: comparable with the person's own past only.",
  });

const workoutListResponse = z
  .object({
    workouts: z.array(workoutListEntry),
    meta: z.object({
      total: z.number().int().nonnegative(),
      limit: z.number().int().positive(),
      offset: z.number().int().nonnegative(),
      droppedDuplicates: z.number().int().nonnegative(),
    }),
    trainingLoad: trainingLoad
      .optional()
      .describe(
        "v1.44 — on the first page (`offset=0`) only, account-wide whatever the filter. Absent on later pages and older servers.",
      ),
    sports: z
      .array(
        z.object({
          sportType: z.string(),
          count: z.number().int().positive(),
        }),
      )
      .optional()
      .describe(
        "The sports of the whole deduped history whatever the filter, most frequent first: the vocabulary of a sport filter. First page only; absent on later pages and older servers.",
      ),
    sources: z
      .array(z.string())
      .optional()
      .describe(
        "The sources the deduped history comes from, most frequent first. First page only; absent on later pages and older servers.",
      ),
  })
  .meta({ id: "WorkoutListResponse" });

const workoutRouteGeometry = z
  .object({
    geometry: z.unknown(),
    sampleTimestamps: z
      .array(
        z.union([
          isoDateTime(),
          z.object({
            t: isoDateTime(),
            speedMs: z.number().optional(),
            hr: z.number().int().optional(),
          }),
        ]),
      )
      .nullable()
      .describe(
        "One entry per geometry point, as the track was stored: a bare instant, or (from the workout batch and the Apple Health export) an object with its instant and, where recorded, speed (m/s) and heart rate (bpm).",
      ),
  })
  .meta({ id: "WorkoutRouteGeometry" });

// v1.10.0 — route-independent per-workout heart-rate series. Present
// for indoor and outdoor workouts that shipped a `samples` array on
// ingest. `samples` mirrors the ingest shape `[{ t, hr?, speedMs?,
// power?, cadence? }]`; `sampleCount` is the denormalised length.
const workoutHrSeries = z
  .object({
    sampleCount: z.number().int().nonnegative(),
    samples: z.unknown(),
  })
  .meta({ id: "WorkoutHrSeries" });

// #67 — per-workout HR curve, one DTO with explicit provenance. Stored
// `WorkoutSamples` series first, raw PULSE-window reconstruction second.
const workoutHrCurve = z
  .object({
    source: z.enum(["workout_series", "pulse_window"]),
    bucketSec: z.number().int().positive(),
    points: z.array(
      z.object({
        tSec: z.number().int().nonnegative(),
        mean: z.number().int(),
        min: z.number().int(),
        max: z.number().int(),
      }),
    ),
    envelope: z.boolean(),
  })
  .meta({ id: "WorkoutHrCurve" });

// #67 — effort-zone distribution. WHOOP device durations win; else a
// %HRmax fold from the HR curve when an HRmax resolves.
const workoutZones = z
  .object({
    model: z.enum(["whoop", "tanaka"]),
    hrMax: z
      .number()
      .int()
      .nullable()
      .describe(
        "The maximum heart rate the zone bounds are drawn against: the one a connected WHOOP holds for the user when there is one, else the age-predicted value (Tanaka). Null without either.",
      ),
    zones: z.array(
      z.object({
        zone: z.number().int().min(1).max(5),
        lowBpm: z.number().int().nullable(),
        highBpm: z.number().int().nullable(),
        seconds: z.number().int().nonnegative(),
      }),
    ),
  })
  .meta({ id: "WorkoutZones" });

// Apple's own zones as the phone sent them: the request's shape, with the
// rounding applied. A field beside `zones`, whose model and five zones are
// fixed for the clients that know nothing else.
const recordedZones = z
  .object({
    source: z
      .enum(["system", "user", "app"])
      .describe(
        "Who set the zones: iOS by itself, the person in Apple's settings, or the app that recorded the workout.",
      ),
    zones: z
      .array(
        z.object({
          zone: z.number().int().min(1).max(9),
          lowBpm: z.number().optional(),
          highBpm: z.number().optional(),
          seconds: z.number().int().nonnegative(),
        }),
      )
      .min(3)
      .max(9),
  })
  .meta({
    id: "WorkoutRecordedZones",
    description:
      "The heart-rate zones Apple recorded with a workout. Bounds are beats per minute to one decimal; an absent bound is open.",
  });

// #67 — per-kilometre splits, derived server-side from geometry +
// timestamps so the raw timestamp blob can be dropped under `compact=1`.
const workoutSplit = z
  .object({
    km: z.number().int().positive(),
    durationSec: z.number().int().nonnegative(),
    paceSecPerKm: z.number().int().nonnegative(),
  })
  .meta({ id: "WorkoutSplit" });

// #67 — own-history average for the sport (comparison line).
const workoutSportContext = z
  .object({
    count: z.number().int().nonnegative(),
    avgDurationSec: z.number().int().nonnegative(),
    avgDistanceM: z.number().nullable(),
    avgAvgHr: z.number().int().nullable(),
  })
  .meta({ id: "WorkoutSportContext" });

const workoutActivityInsight = z
  .object({
    /** Plain text. No markup of any kind — clients render it as text. */
    paragraph: z.string(),
    generatedAt: isoDateTime(),
  })
  .meta({ id: "WorkoutActivityInsight" });

/**
 * #1343 — the watch's own figures for one session, read server-side from the
 * workout's metadata (the FIT import's keys, the Garmin and WHOOP
 * integrations' as a fallback). Every figure is null when the source did not
 * compute it.
 */
const workoutPerformance = z
  .object({
    strain: z
      .number()
      .nullable()
      .describe(
        "WHOOP's strain for the session, 0–21. Also present on a session another source won when a WHOOP band recorded it too.",
      ),
    aerobicTrainingEffect: z.number().nullable().describe("0–5 score."),
    anaerobicTrainingEffect: z.number().nullable().describe("0–5 score."),
    trainingLoad: z.number().nullable(),
    recoveryTimeMin: z
      .number()
      .nullable()
      .describe("Minutes until the watch considers the person recovered."),
    sweatLossMl: z.number().nullable().describe("Estimated, millilitres."),
    avgPowerW: z.number().nullable(),
    avgVerticalOscillationMm: z.number().nullable(),
    avgGroundContactTimeMs: z.number().nullable(),
    avgGroundContactBalancePct: z
      .number()
      .nullable()
      .describe("The left foot's share of ground contact, percent."),
  })
  .meta({ id: "WorkoutPerformance" });

const workoutDetailResponse = z
  .object({
    id: z.string(),
    sportType: z.string(),
    startedAt: isoDateTime(),
    endedAt: isoDateTime(),
    /**
     * The local calendar day the session belongs to, `YYYY-MM-DD`, resolved
     * server-side from `startedAt` in the user's timezone. Clients address
     * the day-scoped reads with it instead of deriving a day from the
     * timestamp in their own zone.
     */
    dayKey: z.string(),
    durationSec: z.number().int().nonnegative(),
    distanceM: z.number().nullable(),
    activeEnergyKcal: z.number().nullable(),
    avgHr: z.number().int().nullable(),
    maxHr: z.number().int().nullable(),
    minHr: z.number().int().nullable(),
    storedAvgHr: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe(
        "The row's own average heart rate (v1.42). `avgHr` may be filled in from a same-session twin by the canonical picker; this is the stored value, which an edit of a hand-entered workout sends back so the twin's value is not written onto it.",
      ),
    storedMaxHr: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe(
        "The row's own maximum heart rate (v1.42), as `storedAvgHr` is to `avgHr`.",
      ),
    stepCount: z.number().int().nullable(),
    elevationM: z.number().nullable(),
    pauseDurationSec: z.number().int().nullable(),
    source: measurementSourceEnum,
    externalId: z.string().nullable(),
    metadata: z.unknown().nullable(),
    title: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The session's own title as the recording app named it (Health Connect `ExerciseSessionRecord.title`). Stored encrypted; null when it has none.",
      ),
    notes: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The note written on the session in the recording app. Stored encrypted; null when it has none.",
      ),
    performance: workoutPerformance.nullable().optional(),
    route: workoutRouteGeometry.nullable(),
    samples: workoutHrSeries.nullable(),
    // #67 enrichment — additive; absent from a pre-enrichment client's
    // expectations, opt-in `compact=1` only trims the raw blobs above.
    hrSeries: workoutHrCurve.nullable(),
    zones: workoutZones.nullable(),
    heartRateZones: recordedZones
      .nullable()
      .optional()
      .describe(
        "Since v1.51.0 (feature `workout.heart-rate-zones`): Apple's own zones of this workout, or of the canonical row of its session; null without any. Show them in place of `zones` when present and compute nothing; `zones` stays as it was.",
      ),
    splits: z.array(workoutSplit).nullable(),
    sportContext: workoutSportContext.nullable(),
    // The per-workout Activity Insight. Additive-nullable and overwhelmingly
    // null: a paragraph exists only for a workout that landed while the
    // feature was live, over the duration floor, under the day's cap and with
    // a provider reachable. Reading this endpoint never generates one.
    aiInsight: workoutActivityInsight.nullable(),
    ai: aiCapabilityState.describe(
      "The `workoutInsights` AI capability. While it is unavailable `aiInsight` is null and the stored paragraph is not even read.",
    ),
    canonicalId: z.string(),
    /**
     * The canonical session before this one in the same sport, or null when
     * this is the first on record. Resolved through the same source-priority
     * picker as the list, so the id always addresses a row the list shows.
     */
    previousWorkoutId: z.string().nullable(),
  })
  .meta({ id: "WorkoutDetailResponse" });

export const workoutPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/workouts": {
    get: {
      tags: ["Measurements"],
      summary: "List workouts (v1.4.32)",
      description:
        "Paginated workout list with cross-source canonical-row dedup. The picker reads the per-user source-priority ladder and clusters workouts of one sport whose starts lie less than five minutes after the cluster's first start — twin workouts (Apple Watch + Withings ScanWatch) collapse to a single canonical row per cluster. A twin just outside `since` / `until` still decides which row inside the range is canonical, so the list agrees with `canonicalId` on the detail. Field names mirror the iOS handoff contract: `distanceM`, `activeEnergyKcal`, `avgHr`, `maxHr`.",
      requestParams: {
        query: z.object({
          limit: z.coerce.number().int().min(1).max(200).optional(),
          offset: z.coerce.number().int().min(0).optional(),
          since: isoDateTime().optional(),
          until: isoDateTime().optional(),
          sportType: z.string().optional(),
        }),
      },
      responses: {
        "200": {
          description: "Canonical workout page.",
          content: {
            "application/json": {
              schema: dataEnvelope(workoutListResponse, "ListWorkoutsResponse"),
            },
          },
        },
        ...recordRefusal(MODULE_DISABLED_DESCRIPTION),
        ...stdResponses,
      },
    },
  },
  "/api/workouts/{id}": {
    get: {
      tags: ["Measurements"],
      summary: "Workout detail (v1.4.32)",
      description:
        "Single-workout envelope. Owns the optional `WorkoutRoute` GeoJSON geometry + `canonicalId` pointer that resolves to the cluster winner so deep-links into non-canonical twin rows can redirect cleanly. Additive enrichment fields (`hrSeries`, `zones`, `splits`, `sportContext`) are computed server-side. `aiInsight` is a pure read of a per-workout paragraph written by a background job when the workout landed; it is null for every workout that predates the feature or was re-synced, and while the `workoutInsights` AI capability is unavailable (`ai` says why), and reading this endpoint never generates one. `compact=1` (sent by the web client) drops the raw `samples.samples` HR blob and `route.sampleTimestamps` array from the response; without it the payload is byte-identical to the v1.4.32 contract. Cross-user rows surface as 404 (existence channel sealed).",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: z.object({
          compact: z.enum(["1"]).optional(),
        }),
      },
      responses: {
        "200": {
          description: "Workout detail.",
          content: {
            "application/json": {
              schema: dataEnvelope(workoutDetailResponse, "GetWorkoutResponse"),
            },
          },
        },
        "404": {
          description: "Workout not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...moduleDisabledResponse,
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Measurements"],
      summary: "Delete a workout",
      description:
        'Removes a workout from any source outright, with its child rows, and any personal record that workout set; a silent detection pass then re-derives the previous best. A workout with an `externalId` is remembered by `(source, externalId)`, so a later sync or batch of the same workout is dropped instead of written back: the batch routes answer such an entry `skipped` with `reason: "deleted_in_healthlog"`. A deletion at the source (`DELETE /api/workouts/by-external-ids`) is not remembered. Own record only: a cookie session or a wildcard token. Another user\'s row answers 404.',
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "Deleted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.literal(true) }),
                "DeleteWorkoutResponse",
              ),
            },
          },
        },
        "404": {
          description: "Workout not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/workouts/batch": {
    post: {
      parameters: [
        idempotencyKeyParameter,
        gzipBodyParameter("workout.batch", "5 MiB"),
      ],
      requestParams: { header: finalReasonsHeader(["unwritable"]) },
      tags: ["Measurements"],
      summary: "Typed workout batch ingest (v1.4.25 W16b)",
      description:
        'Server-side ingest endpoint for HKWorkout records (iOS) and Withings activity rows (server-to-server). Up to 100 workouts per call; nested route geometry (GeoJSON LineString) is capped at 20 000 points and stored in a 1:1 `WorkoutRoute` row keyed by `workoutId`. Idempotent via the `Idempotency-Key` header (replay window 24h). Per-entry status (`inserted | duplicate | enriched | updated | skipped`) lets the iOS sync cursor checkpoint accurately. `skipped` with reason `unwritable` is a workout the database refused; the others of the batch are stored. An entry matching a stored workout is first-write-wins for the workout row, except a hand-entered one (`source: MANUAL` with a `manual:` externalId), which a resend with other values overwrites and reports `updated` (since v1.51.0 it takes a missing `samples` or `route` like any other, `enriched` when nothing else changed, and a `route` that cannot be read leaves the stored climb alone); when it carries a `samples` array and the stored workout has no heart-rate series, the series is attached and the entry reports `enriched` (repeatable: a workout that already has a series is a no-op). The same holds for a `route` while the account keeps tracks (`storeWorkoutRoutes`): a stored workout without a track gets the one the entry carries, sealed like any other, and the entry reports `enriched`; a workout that already has a track keeps it. An entry that attaches both reports one `enriched`. Since v1.51.0 (feature `workout.heart-rate-zones`) an `APPLE_HEALTH` entry may carry `heartRateZones`, the zones Apple recorded with the workout: 3 to 9 of them, numbered from 1 without a gap, bounds rising and never overlapping, an absent bound open (a first zone from 0 is read as open too). They are attached to a stored workout that has none the same way (`enriched`), the first ones stand, and they are ignored on an entry of any other source. Never send them under `metadata.zoneDurations`, which is read as WHOOP data. Since v1.51.0 `samples`, a `route` or `heartRateZones` that fail validation cost only themselves: the workout is stored without that part, answers `inserted`, `enriched` or `duplicate` as usual, and carries `omitted` and `reason` (`invalid_samples`, `invalid_route`, `invalid_heart_rate_zones`). The part is left out whole, not thinned to its valid points, and can be sent again under the same `externalId`; an entry without one would be stored a second time. When two entries of a batch are the same workout and one lost a part, the stored workout takes the valid part from either. An entry whose workout the person deleted in HealthLog is refused on its own with `reason: "deleted_in_healthlog"` — the rest of the batch still lands. The request body ceiling is 5 MB enforced at the HTTP layer — clients above the ceiling receive a 413 with `workout.batch.payload_too_large`.\n\n' +
        "**Narrow token.** Also reachable with a `workouts:write` Bearer (minted at `POST /api/tokens/workouts`), the supported way to push workouts from a bridge that is not the phone. This route is the scope's only one. Such a credential writes only on its owner's own record; its workouts are attributed `EXTERNAL`, resolved from the credential, and it may not name a source itself, so a batch in which any entry carries one, `MANUAL` and `APPLE_HEALTH` alike, is refused 422 (`workout.batch.source_not_permitted`) and nothing is written. `EXTERNAL` gives those writes their own `(userId, source, externalId)` namespace, so a bridge's ids can never collide with the phone's. Every other narrow token, `measurements:write` included, is refused 403.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: createBatchWorkoutSchema } },
      },
      responses: {
        ...idempotentWrite(),
        "200": {
          description: "Batch processed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                workoutBatchResponse,
                "BatchWorkoutsResponse",
              ),
            },
          },
        },
        ...gzipBodyResponses("workout.batch", "5 MiB"),
        "400": {
          description:
            "Batch validation failed (over-cap or schema reject), or `workout.batch.gzip_invalid`: a `gzip` body that is not gzip, cut short or corrupt; send the batch uncompressed.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        // After the spread: `stdResponses` carries a generic 422 that would
        // otherwise overwrite this wording.
        "422": {
          description:
            "A narrow `workouts:write` credential sent a batch in which an entry names a source, any source (`workout.batch.source_not_permitted`). Nothing was written; resending the batch unchanged is refused the same way. Omit `source` and the server attributes the rows `EXTERNAL`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
};
