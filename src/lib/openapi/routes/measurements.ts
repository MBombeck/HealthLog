/**
 * OpenAPI route table — measurements, batch ingest, bulk delete, sleep night.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`.
 * Schemas come from `src/lib/validations/*` where shared with the
 * runtime request parsing, so the wire contract stays single-source.
 */
import {
  seriesChange,
  seriesReferenceLine,
  trendVerdict,
} from "./trend-verdict";
import { z } from "zod/v4";
import type { ZodOpenApiObject } from "zod-openapi";
import { updateMeasurementSchema } from "@/lib/validations/measurement";
import { seriesBatchQuerySchema } from "@/lib/validations/series-batch";
import { bpTimeOfDayQuerySchema } from "@/lib/validations/bp-time-of-day";
import { deviceTypeEnum } from "@/lib/validations/source-priority";
import { sleepStageEntrySchema } from "@/lib/validations/sleep-stage-entry";
import { putSleepRatingSchema } from "@/lib/validations/sleep-rating";
import {
  MODULE_DISABLED_DESCRIPTION,
  createMeasurementSchema,
  dataEnvelope,
  errorEnvelope,
  gzipBodyParameter,
  gzipBodyResponses,
  idempotencyKeyParameter,
  idempotentWrite,
  listMeasurementsSchema,
  newerNamesHeader,
  measurementSourceEnum,
  measurementTypeEnum,
  recordRefusal,
  SHARING_NOT_PERMITTED_DESCRIPTION,
  recordWriteRateLimitResponse,
  stdResponses,
  SHARED_KINDS_DESCRIPTION,
} from "./shared";
import { finalReasonsHeader } from "./final-reasons";
import { isoDateTime } from "@/lib/validations/datetime";
import { dayTotalReplacesSchema } from "@/lib/validations/day-total-replaces";
import { NIGHT_OVERLAY_KINDS } from "@/lib/sleep/night-overlay-kinds";

const batchEntrySchema = z
  .object({
    hkIdentifier: z
      .string()
      .min(1)
      .max(120)
      .describe(
        "HealthKit identifier (e.g. `HKQuantityTypeIdentifierBodyMass`).",
      ),
    value: z
      .number()
      .finite()
      .describe(
        "Raw HealthKit reading in Apple's native unit; the server applies any canonical scaling at ingest. For a 10-minute heart-rate bucket (see `externalId`) this is the bucket's AVERAGE bpm; the bucket's spread rides `valueMin` / `valueMax`.",
      ),
    valueMin: z
      .number()
      .finite()
      .optional()
      .describe(
        "v1.19.2 (iOS #34 extension) — the bucket's MINIMUM bpm for a 10-minute heart-rate bucket (see `externalId`). Persisted ONLY on a well-formed `stats:HKQuantityTypeIdentifierHeartRate:<bucket-start>` row; ignored (stored null) on every other entry. Omit on a pre-v1.19.2 client — the bucket keeps the avg-only contract.",
      ),
    valueMax: z
      .number()
      .finite()
      .optional()
      .describe(
        "v1.19.2 (iOS #34 extension) — the bucket's MAXIMUM bpm for a 10-minute heart-rate bucket (see `externalId`). Persisted ONLY on a well-formed `stats:HKQuantityTypeIdentifierHeartRate:<bucket-start>` row; ignored (stored null) on every other entry. Omit on a pre-v1.19.2 client — the bucket keeps the avg-only contract.",
      ),
    unit: z
      .string()
      .min(1)
      .max(60)
      .describe(
        "Apple's `HKUnit` string for `value`, captured for audit: the server records it and never validates `value` against it. `value` is read in Apple's own `HKUnit` for the identifier — `m` for a length, `kg` for body mass, `kcal` for energy, `degC` for temperature, a `fraction` for the percent-shaped ones (oxygen saturation, body fat) — and HealthLog applies its storage scaling after that. A waist circumference sent as `0.86` in `m` is stored as `86` `cm`; an oxygen saturation sent as `0.98` in `fraction` is stored as `98` `%`. Send the sample in Apple's unit, not in HealthLog's.",
      ),
    startDate: isoDateTime(),
    endDate: isoDateTime(),
    sleepStage: z
      .number()
      .int()
      .min(0)
      .max(20)
      .optional()
      .describe(
        "HKCategoryValueSleepAnalysis codepoint; only for sleep samples.",
      ),
    categoryValue: z
      .number()
      .int()
      .min(0)
      .max(20)
      .optional()
      .describe(
        "v1.10.0 — `HKCategoryValue` codepoint for an EVENT-class category sample (irregular-rhythm, high/low-HR, walking-steadiness, breathing-disturbance, hypertension, low cardio fitness). Carries the device's own classification verdict / severity, which the server resolves to a stored `rhythmClassification`. HealthLog stores ONLY the device's result — it never re-classifies. Since v1.48.2 it is also the stored value of the two category states, `HKCategoryTypeIdentifierMenopausalState` (1 menopause, 2 perimenopause, 3 none) and `HKCategoryTypeIdentifierBleedingAfterMenopause` (1 unspecified, 2 light, 3 medium, 4 heavy, 5 none): for those `value` is ignored, an entry without `categoryValue` is skipped `unmappable_identifier`, and a codepoint outside the list is skipped `value_out_of_range`. Ignored for every other identifier. Fields this schema does not name (`insulinDeliveryReason`, `metadata`) are ignored, never refused.",
      ),
    assessmentAnswers: z
      .array(z.number().finite())
      .max(12)
      .optional()
      .describe(
        "Only for `HKScoredAssessmentTypeIdentifierPHQ9` (9 answers) and `HKScoredAssessmentTypeIdentifierGAD7` (7 answers): the per-item answers, each 0–3, in the order the instrument asks them. `value` carries the total (PHQ-9 0–27, GAD-7 0–21), `startDate` the time it was taken, `externalId` the `HKSample.uuid`. A scored assessment is written to the screener history (`GET /api/mental-health/assessments`), with `source = APPLE_HEALTH`, and its total reaches the PHQ9_SCORE / GAD7_SCORE trend through the same server-computed row an in-app check-in writes; it is never stored as a measurement of its own. With the answers the server scores them and refuses the entry (`invalid_assessment_answers`) when their sum is not `value` or one is out of range, and a non-zero PHQ-9 item 9 sets `item9Flagged`; without them the administration is score only and its detail read reports `itemsUnavailable: true`. Other per-entry refusals: `module_disabled` (the mental-health module is off), `unsupported_source` (a `MANUAL` entry or a bridge token), `value_out_of_range`, `implausible_timestamp`. A re-sent sample, or one whose administration was deleted, answers `duplicate`. Ignored for every other identifier.",
      ),
    externalId: z
      .string()
      .min(1)
      .max(120)
      .describe(
        "Dedup key for the `(userId, type, source, externalId)` composite index. Four shapes:\n" +
          "• `HKSample.uuid` — a per-sample reading. First-write-wins: a re-post returns `duplicate` and the stored row is immutable.\n" +
          "• `stats:<HKQuantityTypeIdentifier>:<YYYY-MM-DD>` — a per-day cumulative total (Steps, Active Energy, Sleep Duration, Walking/Running Distance, Flights Climbed). A re-post OVERWRITES the row and returns `updated`. A date that is not on the calendar (`2026-02-30`) is `skipped` with reason `malformed_day_total_id`.\n" +
          "• `stats:HKQuantityTypeIdentifierHeartRate:<bucket-start>` — v1.19.0 (iOS #34), refined to 10-minute granularity in v1.30.7, heart-rate bucket carrying the bucket's AVERAGE bpm as one PULSE row. `<bucket-start>` is the ISO-8601 UTC 10-minute boundary — zeroed seconds/millis, minutes ∈ {00,10,20,30,40,50}, trailing `Z` (e.g. `2026-06-21T14:10:00.000Z`). A re-post OVERWRITES the row and returns `updated`, so iOS uploads ~144 rows/day instead of one per raw HR sample. A row that targets this prefix with a malformed bucket-start suffix is `skipped` with reason `malformed_hr_bucket_id`.\n" +
          "• `stats:<HKQuantityTypeIdentifier>:<YYYY-MM-DD>T<HH>` — v1.43 (ios #77), only when `GET /api/auth/me` reports `features.cumulativeHourBuckets: true`: one local hour's SUM of steps, active energy, walking and running distance or flights climbed, the date and the zero-padded hour being the local hour in the account's zone (`timezone` on `/api/auth/me`). `value` is the hour's sum in the unit of the day form, `startDate` the first instant of that local hour, `endDate` one hour later. Such a row is never a measurement and never changes the day total, which stays the day form: it feeds the intraday profile behind the same-time baseline (a day with at least four posted hours is built from them). A re-post overwrites (`updated`). Skipped with `hour_bucket_misaligned` when `startDate` is not the start of that local hour, `hour_bucket_unsupported_type` for any other identifier or a `MANUAL` / bridge entry, `hour_bucket_too_old` when the day is more than 400 days back.\n" +
          "The id MUST be stable across app restarts. An object description or memory address (`<Class: 0x…>`, `0x12ab34cd`) is a new value on every launch, so it can never match its own earlier row; such an entry is `skipped` with reason `unstable_external_id` while the rest of the batch still lands.",
      ),
    externalSourceVersion: z.string().min(1).max(120).optional(),
    computedAt: isoDateTime()
      .optional()
      .describe(
        "Since v1.49.0, on a `stats:` entry: when the client computed this day total. A write of the same row carrying an earlier `computedAt` than the stored row's is refused, `skipped` with reason `stale`, so an out-of-order replay never replaces a newer total; an equal or later one writes. Without it the entry overwrites as before and the stored row forgets its time, so the next entry that states one writes. Ignored on every other entry. A time more than five minutes ahead of the server's clock counts as the moment it arrives, and an entry sent again unchanged takes the later time.",
      ),
    // On a day total only; ignored on hourly sums, heart-rate windows and
    // samples. Server feature `measurements.stats-replaces`.
    replaces: dayTotalReplacesSchema.optional(),
    // v1.8.6 — optional per-entry source tag. Defaults to
    // `APPLE_HEALTH` server-side when omitted, so legacy clients are
    // unchanged. Restricted to the `{APPLE_HEALTH, MANUAL}` subset of
    // `MeasurementSource`: `WITHINGS` / `IMPORT` are server-owned and
    // rejected on this client-facing route.
    source: z
      .enum(["APPLE_HEALTH", "MANUAL"])
      .optional()
      .describe(
        "Source attribution for the row. Defaults to `APPLE_HEALTH` when omitted. Send `MANUAL` to tag rows the user entered by hand on-device (e.g. the standalone adopt-on-pair backfill). Part of the `(userId, type, source, externalId)` dedup key, so the same externalId under a different source is a distinct row. `WITHINGS` / `IMPORT` are not accepted here.",
      ),
    // v1.4.25 — optional device-type tag fed into the canonical
    // source picker's second axis. NULL is treated as `unknown`;
    // legacy iOS builds that don't ship the field continue to work.
    deviceType: deviceTypeEnum
      .nullable()
      .optional()
      .describe(
        "Device class mapped from `HKDevice.model`. Used by the analytics aggregator to break ties when the same source contributed multiple devices for the same day. Omit (or send null) on legacy clients — the server treats it as `unknown` and the picker falls through.",
      ),
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .optional()
      .describe(
        "IANA time zone the sample was taken in (`HKMetadataKeyTimeZone`, e.g. `America/New_York`). The local day and wall clock of the reading are read in this zone: a night slept abroad files under that zone's wake day, the day view and the daily charts count the reading on that zone's day. Omit it to keep the profile zone (`timezone` on `/api/auth/me`), which is also what every row stored without one means. A name the server cannot read (not a valid IANA name, or one its database does not know) is stored as null and the entry is still written. Not part of any dedup key; a `stats:` re-post updates it. Rollup buckets are UTC days and do not read it.",
      ),
    sourceBundleId: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe(
        "Since v1.51.0 (feature `apple-health.record-origin`, as the next three fields). These four and `glucoseMealTime` describe the sample: a value the server cannot read (empty, over 120 characters, an unknown word) is dropped and the reading stored without it, never refused; control characters are removed. Bundle id of the app that wrote the sample (`HKSource.bundleIdentifier`); there is no field for the source's name, which often carries a person's. Of Apple's own `com.apple.health.<UUID>` only `com.apple.health` is stored. Stored with the device in `externalSourceVersion` as `<app>|<device>`, the shape a Health Connect row has: the device is `deviceManufacturer` and `deviceModel`, or the product type sent as `externalSourceVersion` for an Apple device or without one, so keep sending that. A re-sent sample answers `duplicate` as before and completes a stored row that names no app, or only a phone; a part already known is never replaced, and a row deleted in HealthLog is left alone. Ignored on `stats:` entries, on `source: MANUAL`, and under a `measurements:write` token. When the app belongs to a directly connected integration that already delivered the same reading, the entry answers `duplicate` with reason `same_reading_other_source`.",
      ),
    deviceManufacturer: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe("`HKDevice.manufacturer`, see `sourceBundleId`."),
    deviceModel: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe("`HKDevice.model`, see `sourceBundleId`."),
    recordingMethod: z
      .enum(["ACTIVE", "AUTOMATIC", "MANUAL"])
      .optional()
      .describe(
        "How the sample came about: `MANUAL` when `HKMetadataKeyWasUserEntered` is true, else `AUTOMATIC`. Fills a stored row that never said, never replaces one. Ignored where `sourceBundleId` is.",
      ),
    glucoseMealTime: z
      .enum(["preprandial", "postprandial"])
      .optional()
      .describe(
        "Since v1.51.0 (feature `apple-health.glucose-meal-time`). `HKMetadataKeyBloodGlucoseMealTime`, only for `HKQuantityTypeIdentifierBloodGlucose`, ignored elsewhere. `postprandial` is stored as `glucoseContext: POSTPRANDIAL`. `preprandial` is accepted and stored without a context: just before a meal is not the fasting state `FASTING` stands for. Leave it out when unknown. A re-sent sample fills the context of a stored row that has none and was not edited since; it still answers `duplicate`, and the row's `syncVersion` rises.",
      ),
  })
  .meta({ id: "AppleHealthBatchEntry" });

const batchPayloadSchema = z
  .object({
    entries: z.array(batchEntrySchema).min(1).max(500),
    // v1.32.8 (iOS #66) — optional per-request diagnostic tag naming what woke
    // the client for this sync. Diagnostic only: it is recorded on the ingest
    // wide event and on the account's HealthKit diagnostic fields, which
    // `GET /api/integrations/healthkit` publishes. It is never deduped on or
    // used in attribution — sending it or omitting it produces byte-identical
    // row outcomes. Omit on any client that does not track its wake reason.
    syncTrigger: z
      .enum(["foreground", "background", "push", "manual", "backfill"])
      .optional()
      .describe(
        'Diagnostic-only. Names what triggered this sync (foreground app open, background refresh, a push wake, or a user-initiated `manual` "Sync all" run, since v1.42). `backfill` (v1.43, ios #77; send it only when `GET /api/auth/me` reports `features.syncTriggerBackfill: true`, an older server refuses the whole batch with 422) names a history catch-up: it moves only `syncProgress` and the per-type `lastBackfillAt` in `GET /api/integrations/healthkit`, never `lastReceivedAt`, `lastTrigger`, `lastBackgroundAt`, `lastSyncTrigger`, `lastBackgroundSyncAt` or the sync checkpoint. Recorded on the ingest wide event and kept on the account as `lastSyncTrigger` — plus `lastBackgroundSyncAt` for a `background` or `push` trigger — both readable from `GET /api/integrations/healthkit`. Since v1.42 it is also recorded per measurement type the batch brought something new or changed for (Apple Health rows only), served as `lastReceivedAt` / `lastTrigger` / `lastNewSampleAt` on each `metricFreshness` entry of that read, plus `lastBackgroundAt` (since v1.42.4) for a `background` trigger. Since v1.45 a type the batch carried with duplicates only (an unchanged `stats:` re-post included) moves only its `lastSeenDuplicateAt`. It does not affect dedup, attribution, or how any sample is stored. Optional and backward-compatible: pre-#66 clients omit it.',
      ),
  })
  .meta({
    id: "AppleHealthBatchRequest",
    description:
      "Apple Health batch ingest. ≤500 entries per call; idempotent via `Idempotency-Key`.",
  });

const batchEntryResult = z
  .object({
    index: z.number().int().nonnegative(),
    status: z
      .enum(["inserted", "updated", "duplicate", "skipped", "failed"])
      .describe(
        "`inserted`/`duplicate` — the row landed (advance the cursor); a `duplicate` with reason `unwritable` or `malformed_day_total_id` did not, see `X-HealthLog-Final-Reasons`. `updated` — a `stats:` aggregate overwrote an existing row. `skipped` — final for the entry as sent; see `reason` (`unwritable`: the database refused the row). `failed` — retryable database failure that must not advance the entry cursor; the response is not replayed for its `Idempotency-Key`.",
      ),
    reason: z
      .string()
      .optional()
      .describe(
        "Why a row was `skipped` or a `duplicate`. On a `skipped`: `deleted_in_healthlog` (since v1.49.0), an immutable sample whose `(type, source, externalId)` names a row the person deleted in HealthLog (web, app or MCP); it stays deleted and nothing is written. Final: drop the entry. Since v1.51.0 also a sample whose `sourceBundleId` names the app of a directly connected integration whose own row of the same reading the person deleted. A sample the phone reported deleted through `DELETE /api/measurements/by-external-ids` is the other case: posted again, it is back in Apple Health, and the deleted row is written again in place (`updated`), as is a sample a direct reading had replaced once the provider took that reading back. A `stats:` aggregate is a day's total, not a sample, and a re-post writes it again unless the person deleted it. `excluded` (since v1.51.0, on a `skipped`): the person keeps this metric, or this date range of it, out of the source's sync (`/api/integrations/sync-exclusions`). Final: drop the entry. `stale` (since v1.49.0, on a `skipped`): a `stats:` entry whose `computedAt` is earlier than the one the stored row was written with; the newer total stays. Final: drop the entry. `lower_than_stored` (since v1.51.0, on a `skipped`): a day total lower than the stored one whose `replaces` does not name it; the stored total stays. Final: drop the entry and do not remember it as sent. `superseded_in_batch`: a later entry of the same batch carries the same `stats:` id. `folded_window` (since v1.42): a raw sample of a dense or mean type whose local day lies before the fold boundary and whose hour or day a live `stats:` row of the same source already covers. Nothing to retry; treat it like any duplicate. `same_reading_other_source` (since v1.51.0, on a `duplicate`): the entry's `sourceBundleId` names the app of a directly connected integration, and that integration already delivered the same reading (same type, the same value at the precision it is shown in, within two seconds; a blood pressure only when both halves agree). Nothing to retry. When the sample came first instead, the integration's own write retires it, and so does a re-post that first names the app of a stored sample; one row stays in either order, unless both rows carry a note or meal time and the two differ. The server keeps the replaced sample out of sight and shows it again by itself when the direct reading goes because its date range is ignored or the provider took it back. `hour_bucket_misaligned`, `hour_bucket_unsupported_type`, `hour_bucket_too_old` (since v1.43): an hourly `stats:<HK>:<YYYY-MM-DD>T<HH>` row the server refused, see `externalId`; permanent for the row as sent.",
      ),
    convertedValue: z
      .number()
      .optional()
      .describe(
        "Only on a `value_out_of_range` skip (since v1.39.1): the entry's value after conversion into the stored unit, which is the number the band was checked against. A HealthKit fraction that should have been a percent shows up here a hundred times off.",
      ),
    range: z
      .object({
        min: z.number(),
        max: z.number(),
        unit: z.string(),
      })
      .optional()
      .describe(
        "Only on a `value_out_of_range` skip (since v1.39.1): the plausibility band that refused the entry, in the stored unit. Both edges are inclusive. A skip is permanent for the value as sent; resending it unchanged skips it again.",
      ),
  })
  .meta({ id: "AppleHealthBatchEntryResult" });

const batchResponse = z
  .object({
    processed: z.number().int().nonnegative(),
    inserted: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    duplicates: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    skipped: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        reason: z.string(),
      }),
    ),
    entries: z.array(batchEntryResult),
  })
  .meta({ id: "AppleHealthBatchResponse" });

const deleteByExternalIdsRequest = z
  .object({
    externalIds: z.array(z.string().min(1).max(120)).min(0).max(500),
    source: z.enum(["APPLE_HEALTH", "CLINIC"]).default("APPLE_HEALTH").meta({
      description:
        "Whose rows the ids name: the app's own samples, or, with `CLINIC`, the vital signs `POST /api/labs/fhir-batch` stored. Send it only to a server that lists `clinical-records.vital-signs`; an older one refuses the field with 422.",
    }),
    computedAt: isoDateTime().optional().meta({
      description:
        "When the phone found the `stats:` rows of the list (day totals, heart-rate windows) empty. A total sent afterwards with an earlier `computedAt` is answered `skipped`, reason `stale`, instead of bringing the row back, and a row computed later than this is not deleted. A time more than five minutes ahead of the server's clock counts as the moment it arrives. Samples in the list ignore it. Send it only to a server that lists `measurements.stats-deletion-computed-at`; an older one refuses the field with 422.",
    }),
  })
  .meta({
    id: "MeasurementsDeleteByExternalIdsRequest",
    description:
      "iOS deletion-sync. Up to 500 externalIds per call; matching rows owned by other users are silently skipped (cross-user 404 guard).",
  });

const deleteByExternalIdsResponse = z
  .object({
    deletedCount: z.number().int().nonnegative(),
  })
  .meta({ id: "MeasurementsDeleteByExternalIdsResult" });

// v1.15.13 — multi-select bulk soft-delete for the measurements
// management list. Ids are scoped to the caller; forged / foreign ids
// are silent no-ops (no existence leak). Soft-delete (tombstone), so the
// rows surface in the `/api/sync/changes` delta feed.
const bulkDeleteMeasurementsRequest = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(200),
  })
  .meta({
    id: "MeasurementsBulkDeleteRequest",
    description:
      "1..200 measurement ids, scoped to the caller. Forged / foreign ids are silently skipped (no existence leak).",
  });

const bulkDeleteMeasurementsResponse = z
  .object({
    deleted: z.number().int().nonnegative(),
  })
  .meta({ id: "MeasurementsBulkDeleteResult" });

const deleteMatchingMeasurementsRequest = z
  .object({
    type: measurementTypeEnum.optional(),
    sourceEq: measurementSourceEnum.optional(),
    from: isoDateTime().optional(),
    to: isoDateTime().optional(),
    valueMin: z.number().optional(),
    valueMax: z.number().optional(),
    preview: z
      .literal(true)
      .optional()
      .describe("Answer what would be deleted; nothing changes."),
    expectedCount: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        "The count the person confirmed. Refused with 409 when the match holds a different number now.",
      ),
  })
  .meta({
    id: "MeasurementsDeleteMatchingRequest",
    description:
      "The measurement list's filters, at least one of `type`, `sourceEq`, `from` and `to`, and exactly one of `preview: true` and `expectedCount`.",
  });

const deleteMatchingMeasurementsPreview = z
  .object({
    count: z.number().int().nonnegative(),
    earliest: isoDateTime().nullable(),
    latest: isoDateTime().nullable(),
    types: z.array(measurementTypeEnum),
    sources: z.array(measurementSourceEnum),
  })
  .meta({ id: "MeasurementsDeleteMatchingPreview" });

// v1.16.4 — un-tombstone for the management list's delete-Undo
// affordance. Same id-scoping rules as the bulk delete: forged /
// foreign / not-deleted ids are silent no-ops.
const restoreMeasurementsRequest = z
  .object({
    ids: z.array(z.string().min(1)).min(1).max(200),
  })
  .meta({
    id: "MeasurementsRestoreRequest",
    description:
      "1..200 measurement ids, scoped to the caller. Forged / foreign / not-deleted ids are silently skipped (no existence leak).",
  });

const restoreMeasurementsResponse = z
  .object({
    restored: z.number().int().nonnegative(),
  })
  .meta({ id: "MeasurementsRestoreResult" });

export const measurementResource = z
  .object({
    id: z
      .string()
      .describe(
        "Stored row id, or a synthetic key (`day:<type>:<dayKey>`, `sleep-seg:<dayKey>:<n>`) on the collapsed list modes.",
      ),
    type: measurementTypeEnum,
    value: z.number(),
    unit: z.string(),
    measuredAt: isoDateTime(),
    source: measurementSourceEnum,
    notes: z.string().nullable().optional(),
    // The list / detail reads hand back the whole stored row minus the
    // `notesEncrypted` ciphertext, so every remaining scalar column is on the
    // wire. Optional rather than required because the collapsed list modes
    // (day-sum, sleep-segment) synthesise rows that carry only the display
    // fields above.
    userId: z.string().optional(),
    valueMin: z
      .number()
      .nullable()
      .optional()
      .describe(
        "Bucket MINIMUM — set only on an hourly heart-rate `stats:` row.",
      ),
    valueMax: z
      .number()
      .nullable()
      .optional()
      .describe(
        "Bucket MAXIMUM — set only on an hourly heart-rate `stats:` row.",
      ),
    externalId: z
      .string()
      .nullable()
      .optional()
      .describe("External-system dedup key; null for manual entries."),
    externalSourceVersion: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Where a relayed reading came from. `<app>|<device>` on `HEALTH_CONNECT` rows and, since v1.51.0, on `APPLE_HEALTH` rows whose sample named its origin (`com.withings.wiScaleNG|Withings Body+`, either side may be empty); a bare product type (`Watch7,1`) or app version on other `APPLE_HEALTH` rows; a source's own marker elsewhere.",
      ),
    aggregationProvenance: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Authority of an aggregate stored under a `stats:` identity: `HEALTHKIT_STATISTICS`, `EXPORT_XML_SOURCE_MAX` or `LEGACY_UNKNOWN`. Null on an ordinary sample row. Decode unknown values leniently.",
      ),
    glucoseContext: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Set only on BLOOD_GLUCOSE rows, and null there too when the writer recorded no classification (a sensor export, a device sync). Never invent one.",
      ),
    sleepStage: z
      .string()
      .nullable()
      .optional()
      .describe("Set only on SLEEP_DURATION rows."),
    rhythmClassification: z
      .string()
      .nullable()
      .optional()
      .describe("Device classification verdict; set only on EVENT rows."),
    deviceType: z
      .string()
      .nullable()
      .optional()
      .describe("`watch | band | ring | phone | scale | other | unknown`."),
    recordingMethod: z
      .enum(["ACTIVE", "AUTOMATIC", "MANUAL"])
      .nullable()
      .optional()
      .describe(
        "How the reading came about, as its writer said: recorded during an activity the person started, recorded automatically, or entered by hand. Null when the writer did not say. Decode unknown values leniently.",
      ),
    timeZone: z
      .string()
      .nullable()
      .optional()
      .describe(
        "IANA zone the reading was taken in, when its writer sent one; null means the profile zone. The reading's local day is read in it.",
      ),
    syncVersion: z
      .number()
      .int()
      .optional()
      .describe(
        "Bumped on every server-side mutation; the last-writer-wins input for cross-device reconciliation.",
      ),
    deletedAt: isoDateTime()
      .nullable()
      .optional()
      .describe("Soft-delete tombstone; null on a live row."),
    createdAt: isoDateTime().optional(),
    updatedAt: isoDateTime().optional(),
    appleHealthMirror: z
      .boolean()
      .optional()
      .describe(
        "Whether the HealthLog app writes this reading into Apple Health. Resolved by the server on every stored row: true for WITHINGS, IMPORT and MANUAL, for an EXTERNAL row whatever its account chose for the token that sent it, false otherwise. Absent on the synthesised list rows.",
      ),
    // Synthesised-row extras — present only on the collapsed day-sum mode.
    dayKey: z.string().optional(),
    sampleCount: z.number().int().optional(),
    // Per-night extras — present only on `type=SLEEP_DURATION` list rows.
    mainAsleepMinutes: z
      .number()
      .int()
      .nonnegative()
      .nullable()
      .optional()
      .describe(
        "The main night's own time asleep in minutes; null on a day of naps alone. On a sleep row `value` is the night: this figure, or on a day of naps alone the naps' total. A nap is never added to a night's `value`; the naps are in `napCount` and `napAsleepMinutes`.",
      ),
    napCount: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe("Naps on the same wake day."),
    napAsleepMinutes: z
      .number()
      .nonnegative()
      .optional()
      .describe("Time asleep across those naps, in minutes."),
    sleepStages: z
      .record(z.string(), z.number().nonnegative())
      .optional()
      .describe(
        "The main night's minutes per stage (`IN_BED`, `ASLEEP`, `AWAKE`, `CORE`, `DEEP`, `REM`), each the union of that stage's spans; empty on a day of naps alone.",
      ),
    inBedMinutes: z
      .number()
      .nonnegative()
      .nullable()
      .optional()
      .describe(
        "The main night's time in bed in minutes, or null when no in-bed span was recorded.",
      ),
    awakeMinutes: z
      .number()
      .nonnegative()
      .nullable()
      .optional()
      .describe(
        "The main night's time awake in bed in minutes, or null when no awake span was recorded.",
      ),
    awakenings: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "Awake spans between the main night's first and last time asleep.",
      ),
  })
  .meta({
    id: "MeasurementResource",
    description:
      "Server-shaped measurement row. GET endpoints return the whole stored row with the decrypted note on `notes` and the `notesEncrypted` ciphertext stripped; the collapsed list modes synthesise rows carrying the display fields plus `dayKey` / `sampleCount`.",
  });

/** The answer to a named-stage `POST /api/measurements` (since v1.39.1). */
const namedSleepStageResult = measurementResource
  .extend({
    status: z
      .enum(["inserted", "updated", "duplicate"])
      .describe(
        "`inserted` — a new row (HTTP 201). `duplicate` — the segment was already stored, by this route or the batch route, and nothing changed (HTTP 200). `updated` — a stored segment with the same stage, source and end was corrected in place, for example a later start (HTTP 200).",
      ),
  })
  .meta({
    id: "NamedSleepStageMeasurement",
    description:
      "The stored SLEEP_DURATION row for a named sleep-stage segment, with what the call did to it.",
  });

/**
 * The aggregate list modes (`aggregate=daily` and the coarser grains) return
 * pre-folded buckets, not stored rows — no `id`, `unit` or `source`.
 */
const aggregatedMeasurementBucket = z
  .object({
    type: measurementTypeEnum,
    value: z.number().describe("The bucket's aggregated value."),
    measuredAt: isoDateTime().describe("Bucket start."),
    count: z.number().int().nonnegative().optional(),
    minValue: z
      .number()
      .nullable()
      .optional()
      .describe(
        "The lowest reading in the bucket; absent on a summed (cumulative) type.",
      ),
    maxValue: z
      .number()
      .nullable()
      .optional()
      .describe(
        "The highest reading in the bucket; absent on a summed (cumulative) type.",
      ),
    unit: z.string().optional(),
  })
  .meta({
    id: "AggregatedMeasurementBucket",
    description:
      "Pre-folded bucket returned by the `aggregate=` list modes instead of a stored row.",
  });

/** `meta` on every `GET /api/measurements` response mode. */
const listMeasurementsMeta = z
  .object({
    total: z.number().int().nonnegative(),
    limit: z.number().int().nonnegative(),
    offset: z.number().int().nonnegative(),
    dayKey: z
      .string()
      .optional()
      .describe("Echoed on the per-sample drill-down modes."),
    groupBy: z
      .enum(["day", "night"])
      .optional()
      .describe("Set on the collapsed day-sum / per-night modes."),
    aggregate: z
      .string()
      .optional()
      .describe("Set on the aggregate modes — the requested grain."),
    partOfDay: z
      .enum(["morning", "midday", "evening"])
      .optional()
      .describe("Echoed when the series was narrowed with `partOfDay`."),
    droppedDuplicates: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "Rows discarded by the cross-source canonical picker on the day-collapse mode.",
      ),
  })
  .meta({ id: "ListMeasurementsMeta" });

/**
 * The answer of `POST /api/measurements`: the written rows and, beside them,
 * the values that were left out or kept.
 */
function writtenReadingsEnvelope<T extends z.ZodType>(payload: T, id: string) {
  return z
    .object({
      data: payload,
      error: z.null(),
      meta: z
        .object({
          requestId: z.string().optional(),
          skipped: z
            .array(
              z.object({
                index: z
                  .number()
                  .int()
                  .nonnegative()
                  .describe("Place of the value in the request array."),
                type: measurementTypeEnum,
                reason: z.enum(["deleted_in_healthlog"]),
              }),
            )
            .optional()
            .describe(
              "Values of an array body that were not written because the person deleted them in HealthLog (`PAP_*` only). Final: do not send them again. `data` holds the written rows in request order, without these.",
            ),
          kept: z
            .array(
              z.object({
                index: z
                  .number()
                  .int()
                  .nonnegative()
                  .describe(
                    "Place of the value in the request array; 0 for a single object.",
                  ),
                type: measurementTypeEnum,
                reason: z.enum(["corrected_in_healthlog"]),
              }),
            )
            .optional()
            .describe(
              "Values that were not written because the person corrected the stored one in HealthLog (`PAP_*` only). Their rows are in `data`; under a `measurements:write` token `data` repeats what was sent, so only this says that another value stands.",
            ),
        })
        .optional(),
    })
    .meta({ id });
}

// ── Sleep night (v1.11.5 hypnogram source) ──────────────────────────

const sleepStageEnum = z.enum([
  "IN_BED",
  "AWAKE",
  "ASLEEP",
  "REM",
  "CORE",
  "DEEP",
]);

const sleepSegmentResource = z.object({
  stage: sleepStageEnum.nullable(),
  start: isoDateTime(),
  end: isoDateTime(),
  minutes: z.number().int().nonnegative(),
});

const sleepSessionResource = z.object({
  night: z
    .string()
    .describe(
      "Wake-day key (YYYY-MM-DD), in `timeZone` when set, else in the profile zone.",
    ),
  timeZone: z
    .string()
    .nullable()
    .optional()
    .describe(
      "The zone the night is read in when its last stage row carries one other than the profile zone (a night slept abroad); null otherwise. Render the night's clock times in it.",
    ),
  source: measurementSourceEnum.nullable(),
  start: isoDateTime(),
  end: isoDateTime(),
  asleepMinutes: z.number().int().nonnegative(),
  inBedMinutes: z.number().int().nonnegative().nullable(),
  awakeMinutes: z.number().int().nonnegative().nullable(),
  awakenings: z.number().int().nonnegative(),
  reconstructed: z
    .boolean()
    .describe(
      "True when the night carries stage totals without a measured order: every stage stamped on one instant (a daily sleep summary, as Garmin and Oura's fallback deliver it) or laid back to back in a fixed order at ingest (WHOOP, Polar). Decided from the shape of the spans, not from the source. Show the stage totals instead of a timeline, and do not recompute it; `awakenings` is 0 for such a night. False when the segments are a measured timeline.",
    ),
  stages: z
    .partialRecord(sleepStageEnum, z.number().int().nonnegative())
    .describe(
      "Minutes per stage. Only the stages the night recorded are present; an absent stage is not zero minutes, it was not measured.",
    ),
  segments: z.array(sleepSegmentResource),
  timeline: z
    .object({
      source: measurementSourceEnum.nullable(),
      deviceType: z.string().nullable(),
      start: isoDateTime(),
      end: isoDateTime(),
      awakenings: z.number().int().nonnegative(),
      segments: z.array(sleepSegmentResource),
    })
    .nullable()
    .optional()
    .describe(
      "On a `reconstructed` night, the order another writer of the same sleep recorded, such as the asleep and awake times the WHOOP app writes to Apple Health for a night WHOOP itself sends only as totals. Draw these segments in place of `segments`, over `start`…`end`, and name `source` as the timeline's source; the totals, `source` and score of the night stay the winner's. Null when the night is measured (its `segments` are the timeline) or no other writer recorded an order.",
    ),
  sourceDiscrepancy: z
    .object({
      deltaMinutes: z
        .number()
        .int()
        .nonnegative()
        .describe(
          "Spread (max − min) of the disagreeing per-writer asleep totals, in minutes.",
        ),
      sources: z.array(
        z.object({
          source: z
            .string()
            .describe("MeasurementSource value of the writer bucket."),
          deviceType: z.string().nullable(),
          asleepMinutes: z.number().int().nonnegative(),
        }),
      ),
    })
    .nullable()
    .describe(
      "Non-null when two writer buckets reported clearly different asleep totals for this session (> 45 min apart and > 20% of the larger total). Observational only — the served totals stay the winning writer's; clients may show a discreet 'sources disagree' hint listing each bucket's total.",
    ),
});

const sleepNightOverlayMetric = z
  .object({
    kind: z
      .enum(NIGHT_OVERLAY_KINDS)
      .describe(
        "The metric. `hrv` is SDNN or RMSSD and `skinTemperature` an absolute wrist reading or a deviation from baseline; `type` says which.",
      ),
    type: measurementTypeEnum,
    unit: z.string().describe("Canonical unit token of `type`."),
    source: measurementSourceEnum,
    points: z
      .array(
        z.object({
          at: isoDateTime().describe(
            "Bucket start. Every metric of the night shares the grid that starts at `from`.",
          ),
          value: z.number().describe("Mean of the bucket's readings."),
          min: z.number(),
          max: z.number(),
        }),
      )
      .describe(
        "The series, ascending, one point per bucket that holds a reading; a missing bucket is a gap, not a zero. Empty when the night holds one value only.",
      ),
    nightValue: z
      .number()
      .nullable()
      .describe(
        "The night's one value (a nightly average from Garmin, Oura or WHOOP, or a single sample) when there is no series. Show it as a number, never as a line.",
      ),
    summary: z
      .object({ min: z.number(), max: z.number(), avg: z.number() })
      .nullable()
      .describe("Over the readings inside the session. Null without a series."),
  })
  .meta({ id: "SleepNightOverlayMetric" });

const sleepNightOverlays = z
  .object({
    from: isoDateTime().describe(
      "Grid origin: the session start less 15 minutes.",
    ),
    to: isoDateTime().describe("Grid end: the session end plus 15 minutes."),
    bucketMinutes: z.number().int().positive(),
    metrics: z
      .array(sleepNightOverlayMetric)
      .describe(
        "One entry per metric the night holds, in a fixed order; a metric without readings that night is absent. One source per metric: the source that recorded the night when it holds the metric, else the user's source ladder for the type.",
      ),
  })
  .meta({ id: "SleepNightOverlays" });

const sleepRatingResponse = z
  .object({
    date: z.string().describe("The wake day rated (YYYY-MM-DD)."),
    rating: z.number().int().min(1).max(5).nullable(),
  })
  .meta({ id: "SleepRatingResource" });

const sleepNightResponse = z
  .object({
    night: z.string().nullable(),
    main: sleepSessionResource.nullable(),
    naps: z.array(sleepSessionResource),
    overlays: sleepNightOverlays
      .nullable()
      .describe(
        "Night metrics to draw as lines over the main night's timeline (#1419), resolved and bucketed server-side; draw them as given. On a `reconstructed` night with a `timeline` they lie over that timeline. Null when there is no main night, or when the main night is `reconstructed` without a `timeline` (stage totals have no timeline to lay a line on).",
      ),
    rating: z
      .number()
      .int()
      .min(1)
      .max(5)
      .nullable()
      .describe(
        "The person's own rating of this night (the Consensus Sleep Diary quality item): 5 very good, 4 good, 3 fair, 2 poor, 1 very poor. Set with `PUT /api/sleep/rating` for the same wake day; null when the night is not rated. Felt, not measured, and part of no score (feature `sleep.night-rating`).",
      ),
  })
  .meta({
    id: "SleepNightResource",
    description:
      "One reconstructed sleep night: the main session's hypnogram segments + breakdown, plus same-wake-day naps surfaced separately. A session is a nap when it holds under three hours asleep centred between 10:00 and 20:00 local time; the main session is the longest session that is not a nap. A day whose only sleep is naps has `main: null` and its naps.",
  });

// ── Sleep rhythm (sleep-debt + chronotype, v1.17.0) ──────────────────
//
// Server-authoritative timing signals computed off the SAME canonical night
// reconstruction the Sleep Score reads. Both carry a calm not-yet-ready state
// (`partial` / `learning`) below their night thresholds — they never assert a
// total / band off thin data.
const sleepDebtResource = z.object({
  state: z
    .enum(["partial", "ready"])
    .describe(
      "`partial` until enough tracked nights exist (calm 'still learning'); `ready` once the rolling window can assert a balance.",
    ),
  debtMinutes: z
    .number()
    .int()
    .nonnegative()
    .describe(
      "Outstanding sleep-debt balance over the window, in minutes, after caps. A night below need adds its shortfall; a night above need pays the balance down (floored at 0). With a device `source`, the device's own sleep debt instead.",
    ),
  needMinutes: z
    .number()
    .int()
    .nonnegative()
    .describe(
      "Age-based sleep need (minutes) used for the per-night deficit. With a device `source`, the device's own sleep need from the same record.",
    ),
  nightsCounted: z.number().int().nonnegative(),
  windowNights: z
    .number()
    .int()
    .positive()
    .describe("Rolling window length in nights."),
  nightsUntilReady: z
    .number()
    .int()
    .nonnegative()
    .describe(
      "Nights still needed before the debt is asserted (0 when ready).",
    ),
  source: measurementSourceEnum.describe(
    "The source the debt figure comes from, picked off the user's `sleepDebt` source ladder. `COMPUTED` is HealthLog's own rolling balance; clients explain the figure when it is `COMPUTED`. A device (`WHOOP`) means the figure is the device's own from its last sleep record, no older than 36 hours: `state` is `ready`, `debtMinutes` and `needMinutes` are the device's, and `nightsCounted` and `windowNights` are 1, so a client names the device in place of a window of nights.",
  ),
});

const chronotypeBandEnum = z.enum([
  "extreme_early",
  "early",
  "intermediate",
  "late",
  "extreme_late",
]);

const chronotypeResource = z.object({
  state: z
    .enum(["learning", "ready"])
    .describe(
      "`learning` until enough free-day nights exist (no band asserted); `ready` once the free-day sample is large enough.",
    ),
  msfMinutes: z
    .number()
    .nullable()
    .describe("Mid-sleep on free days (minutes-of-day), null while learning."),
  msfScMinutes: z
    .number()
    .nullable()
    .describe(
      "Sleep-debt-corrected mid-sleep on free days (MSFsc, minutes-of-day), null while learning.",
    ),
  band: chronotypeBandEnum
    .nullable()
    .describe("MCTQ chronotype band off MSFsc, null while learning."),
  socialJetlagMinutes: z
    .number()
    .nullable()
    .describe(
      "Social jetlag = circular |MSF_work − MSF_free| in minutes, null when one side is missing.",
    ),
  freeNightsCounted: z.number().int().nonnegative(),
  workNightsCounted: z.number().int().nonnegative(),
  freeNightsUntilReady: z
    .number()
    .int()
    .nonnegative()
    .describe("Free-day nights still needed before a band is asserted."),
});

const averageSleepResource = z.object({
  state: z.enum(["partial", "ready"]),
  averageMinutes: z
    .number()
    .int()
    .nonnegative()
    .describe("Mean asleep minutes per scorable night (0 while partial)."),
  nightsCounted: z.number().int().nonnegative(),
  nightsUntilReady: z
    .number()
    .int()
    .nonnegative()
    .describe("Scorable nights still needed before the average is asserted."),
});

// Exported because `GET /api/dashboard/summary` carries the identical DTO on
// its `sleepRhythm` key — the route builds it from the same
// `computeSleepRhythmFromNights` call `/api/sleep/rhythm` uses. Two copies of
// the shape would be two things to keep in step.
export const sleepRhythmResponse = z
  .object({
    sleepDebt: sleepDebtResource,
    chronotype: chronotypeResource,
    averagePerNight: averageSleepResource,
  })
  .meta({
    id: "SleepRhythmResource",
    description:
      "Server-authoritative sleep-rhythm read: the outstanding sleep-debt balance over the rolling window + MCTQ chronotype (MSF/MSFsc band, social jetlag). Free vs work nights default to weekend = free in the user's timezone (no work calendar). A view over existing per-stage SLEEP_DURATION rows — no schema, no new type.",
  });

// `GET /api/personal-records` is documented once, in `./awards.ts`, beside the
// other read of earned bests.

// ── Time-series adapter (iOS chart source) ───────────────────────────
//
// v1.16.16 — documents the long-shipped `GET /api/measurements/series`
// the iOS charts read off. The response is described AS-IS: `points`
// carry `id`/`at`/`value`/`secondary` (the route's wire field names),
// not the canonical `measuredAt`. `secondary` pairs the diastolic value
// for `bloodPressure`; `sleepStages` is per-night stage hours for `sleep`
// and null otherwise. `unit` is the resolved per-kind token (glucose +
// sleep resolve at request time to the user's display unit / hours).
const seriesKindEnum = z.enum([
  "weight",
  "bloodPressure",
  "pulse",
  "bodyFat",
  "glucose",
  "sleep",
  "steps",
  "totalBodyWater",
  "boneMass",
  "oxygenSaturation",
  "restingHeartRate",
  "heartRateVariability",
  "vo2Max",
  "ketones",
  "glucoseKetoneIndex",
]);

const seriesQuerySchema = z.object({
  kind: seriesKindEnum
    .optional()
    .describe("One series. Send either `kind` or `kinds`."),
  kinds: z
    .string()
    .optional()
    .describe(
      "Several series over the same window, comma-separated, at most 8, each once, e.g. `bloodPressure,pulse,weight`. The answer is `{ series: [...] }` in the order asked. Send either `kind` or `kinds`; feature key `measurements.series-kinds`.",
    )
    .meta({ example: "bloodPressure,pulse,weight" }),
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(3650)
    .optional()
    .default(30)
    .describe(
      "Look-back window in days (1..3650, default 30). `sleep` is internally capped to 365 regardless of the requested range.",
    ),
});

const seriesPointSchema = z.object({
  id: z
    .string()
    .describe(
      "Measurement row id; `sleep:<wake-day>` for a sleep night; `day:<local-day>` for a day bucket (`pulse`, `glucose`, `heartRateVariability`, `oxygenSaturation` beyond 90 days); `hour:<ISO start>` for an hour bucket (the same kinds within 90 days when the window holds more than 10 000 readings).",
    ),
  at: isoDateTime().describe("Point timestamp (ISO-8601)."),
  value: z.number().describe("Primary value in the top-level `unit`."),
  secondary: z
    .number()
    .nullable()
    .describe(
      "Diastolic value for `kind=bloodPressure` (paired within ±5 min); null for every other kind.",
    ),
  sleepStages: z
    .record(z.string(), z.number())
    .nullable()
    .optional()
    .describe(
      "Per-stage hours for a `kind=sleep` night (CORE/DEEP/REM/…); null/absent for non-sleep kinds.",
    ),
  valueMin: z
    .number()
    .nullable()
    .optional()
    .describe(
      "v1.19.2 (iOS #34 extension) — per-point MINIMUM for `kind=pulse`. On an aggregated hourly heart-rate bucket `value` is the hour's average and this is the hour's low; null on a per-sample PULSE row and absent for every other kind.",
    ),
  valueMax: z
    .number()
    .nullable()
    .optional()
    .describe(
      "v1.19.2 (iOS #34 extension) — per-point MAXIMUM for `kind=pulse`. On an aggregated hourly heart-rate bucket `value` is the hour's average and this is the hour's high; null on a per-sample PULSE row and absent for every other kind.",
    ),
  gki: z
    .object({
      glucoseId: z.string().describe("The paired glucose reading's id."),
      glucoseAt: isoDateTime().describe(
        "The paired glucose reading's timestamp.",
      ),
      glucoseMmol: z
        .number()
        .describe("The paired glucose in mmol/L, one decimal."),
      ketonesMmol: z
        .number()
        .describe("The ketone reading (beta-hydroxybutyrate), mmol/L."),
    })
    .optional()
    .describe(
      "#1367 — for `kind=glucoseKetoneIndex` only: the readings the index was computed from. `id` and `at` are the ketone reading's. Absent for every other kind.",
    ),
});

const seriesResponse = z
  .object({
    kind: seriesKindEnum,
    unit: z
      .string()
      .describe(
        "Resolved unit token for `value`. `glucose` follows the user's mg/dL|mmol/L preference; `sleep` is `h` (per-night time-asleep in hours); `ketones` is `mmol/L`; `glucoseKetoneIndex` is `ratio`.",
      ),
    points: z.array(seriesPointSchema),
    dayTotals: z
      .array(
        z.object({
          day: z
            .string()
            .describe(
              "Local day, `YYYY-MM-DD`, in the zone of the reading when it carries one, else the profile's.",
            ),
          value: z
            .number()
            .int()
            .nonnegative()
            .describe("The day's total, rounded on the server."),
          source: measurementSourceEnum,
        }),
      )
      .optional()
      .describe(
        "`kind=steps` only, always there for it (possibly empty): the authoritative total per local day, oldest first, over exactly `days` local days with today included and still running. Today is the profile's, or the later day the newest reading was taken on when its zone is ahead of the profile's, so the last `day` can be the profile's tomorrow. One source per day, the first in the person's order, never a sum of two; the per-day chart shows the same number. `source` is where the day's total comes from; tolerate a value you do not know. A day without a reading is absent, not zero. Use it instead of adding up `points`, which start in the middle of the first day. `change` is formed from its finished days and is null under two of them; today stays out, and so does a day that is not over where its readings were taken. A source whose day adds up to 0 gives way to one that counted something. Feature key `measurements.series-day-totals`.",
      ),
    stats: z
      .object({
        mean: z.number(),
        min: z.number(),
        max: z.number(),
        stdDev: z.number(),
        count: z.number().int().nonnegative(),
      })
      .describe("Summary over the returned points; all-zero when empty."),
    direction: trendVerdict
      .nullable()
      .optional()
      .describe("v1.43 — which way a change of this metric counts."),
    change: seriesChange
      .nullable()
      .optional()
      .describe("v1.43 — first and last day value; null under two days."),
    referenceLines: z
      .array(seriesReferenceLine)
      .optional()
      .describe("v1.43 — lines to draw; empty when there is nothing to draw."),
  })
  .meta({
    id: "MeasurementsSeriesResponse",
    description:
      "iOS-friendly per-kind time series: one point per reading (or per reconstructed night for `sleep`), an explicit `unit` token, and a summary `stats` block. Sample-dense kinds (`pulse`, `glucose`, `heartRateVariability`, `oxygenSaturation`) are bucketed server-side: beyond 90 days per local day, and within 90 days per local hour when the window holds more than 10 000 readings (a continuous glucose sensor, a watch or ring recording every minute; a cuff, a fingerstick meter or a few readings a night stay raw). A bucket carries the mean as `value` and otherwise has the shape of a reading of its kind; a `pulse` bucket also carries its range as `valueMin` / `valueMax`, and a `glucose` bucket is converted to the user's unit like a raw reading. `stats` is always computed over the underlying readings, never over the buckets. `glucoseKetoneIndex` (#1367) is derived at read time, never stored: one point per ketone reading above zero that has a glucose reading at the same instant or, failing that, the nearest one within 15 minutes either side; value = glucose (mmol/L, from mg/dL by 18.0182) / ketones (mmol/L), one decimal. Draw it as given; do not recompute it.",
  });

const seriesKindsResponse = z
  .object({
    series: z
      .array(seriesResponse)
      .describe(
        "One answer per requested kind, in the order asked, each the shape of the single-kind answer.",
      ),
  })
  .meta({
    id: "MeasurementsSeriesKindsResponse",
    description:
      "`?kinds=` answer: several series over one window from one request. The account lookups and the dense-window count are read once for all kinds.",
    example: {
      series: [
        {
          kind: "weight",
          unit: "kg",
          points: [
            {
              id: "cm0example0000000000000001",
              at: "2026-11-20T06:45:00.000Z",
              value: 80.4,
              secondary: null,
            },
          ],
          stats: { mean: 80.4, min: 80.4, max: 80.4, stdDev: 0, count: 1 },
          direction: null,
          change: null,
          referenceLines: [],
        },
        {
          kind: "vo2Max",
          unit: "mL/(kg·min)",
          points: [],
          stats: { mean: 0, min: 0, max: 0, stdDev: 0, count: 0 },
          direction: null,
          change: null,
          referenceLines: [],
        },
      ],
    },
  });

// ── Batched daily series (v1.18.6 dashboard fetch coalescing) ────────
//
// Returns every requested MeasurementType's rollup-backed daily series
// in one response so the dashboard chart row does a single round-trip
// instead of one per chart. Each row mirrors the daily-aggregate shape
// `GET /api/measurements?aggregate=daily&source=rollup` emits.
const seriesBatchRowSchema = z.object({
  type: measurementTypeEnum,
  value: z
    .number()
    .describe(
      "The day's mean (spot metrics) or total (cumulative). A row of a coarser tier (a window longer than the daily cap) carries the average day of its bucket, the same quantity: a spot metric's mean of its daily means, a cumulative metric's total over the days of the bucket that hold a reading.",
    ),
  measuredAt: isoDateTime().describe(
    "Day-bucket start (ISO-8601): the user's local midnight. A window longer than the daily cap whose history reaches back more than a year is served from a coarser tier (a UTC week or month); its rows are stamped at noon UTC of the bucket's first day, which falls inside the bucket's own week or month in every zone.",
  ),
  count: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("Underlying raw-row count for the bucket."),
  minValue: z
    .number()
    .nullable()
    .optional()
    .describe("Per-day minimum (spot metrics only; absent for cumulative)."),
  maxValue: z
    .number()
    .nullable()
    .optional()
    .describe("Per-day maximum (spot metrics only; absent for cumulative)."),
});

const seriesBatchResponse = z
  .object({
    series: z
      .partialRecord(measurementTypeEnum, z.array(seriesBatchRowSchema))
      .describe(
        "Per-type daily series, keyed by MeasurementType. Only the requested types are present.",
      ),
  })
  .meta({
    id: "MeasurementsSeriesBatchResponse",
    description:
      "Batched daily series — one rollup-backed series per requested type.",
  });

const bpPartSummary = z
  .object({
    part: z
      .enum(["morning", "midday", "evening"])
      .describe("The part of the day."),
    startHour: z
      .number()
      .int()
      .describe("First local hour of the part (inclusive)."),
    endHour: z
      .number()
      .int()
      .describe(
        "Local hour the part ends at (exclusive). Smaller than `startHour` when the part runs past midnight (evening: 18 to 4).",
      ),
    readingCount: z
      .number()
      .int()
      .describe("Paired systolic/diastolic readings in this part."),
    systolic: z
      .number()
      .int()
      .nullable()
      .describe(
        "Mean systolic in whole mmHg; null while `readingCount` is below `minReadings`.",
      ),
    diastolic: z
      .number()
      .int()
      .nullable()
      .describe("Mean diastolic in whole mmHg; null on the same floor."),
    pulseReadingCount: z
      .number()
      .int()
      .describe(
        "Readings in this part that carried a pulse (same source, within five minutes).",
      ),
    pulse: z
      .number()
      .int()
      .nullable()
      .describe(
        "Mean pulse in whole bpm; null while `pulseReadingCount` is below `minReadings`.",
      ),
  })
  .meta({ id: "BloodPressurePartOfDay" });

const bpTimeOfDayResponse = z
  .object({
    days: z.number().int().describe("The window asked for, in local days."),
    from: isoDateTime().describe("Window start (ISO-8601)."),
    to: isoDateTime().describe(
      "Window end: the last instant of today in the record's time zone.",
    ),
    timeZone: z
      .string()
      .describe("IANA zone the hours were read in (the record's own)."),
    minReadings: z
      .number()
      .int()
      .describe("Readings a part needs before its mean is given."),
    readingCount: z
      .number()
      .int()
      .describe("Paired readings in the window, across the three parts."),
    parts: z
      .array(bpPartSummary)
      .describe("Always three entries: morning, midday, evening, in order."),
    morningEveningDifference: z
      .object({
        systolic: z.number().int(),
        diastolic: z.number().int(),
      })
      .nullable()
      .describe(
        "Morning mean minus evening mean, from the two whole-mmHg means given above (so it equals their difference exactly). Null unless both parts reach `minReadings`.",
      ),
  })
  .meta({ id: "BloodPressureTimeOfDay" });

export const measurementPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/measurements/blood-pressure/time-of-day": {
    get: {
      tags: ["Measurements"],
      summary: "Blood pressure by part of the day",
      description:
        "Morning (04:00 to 11:59), midday (12:00 to 17:59) and evening (18:00 to 03:59) means of the paired blood-pressure readings in the window, read in the record's own time zone, with a count per part and the morning-minus-evening difference. Home monitoring guidance reads morning and evening readings as separate sets; the windows are wide so a waking reading and a late bedtime reading land in the right one. A pair is a systolic with the diastolic of the same source within five minutes, from the source the person's ladder picks for the day (the `bloodPressure` series' rule). Every figure is resolved here; a client renders it as given. Auth via cookie or Bearer.",
      requestParams: {
        query: bpTimeOfDayQuerySchema,
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Resolved summary.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                bpTimeOfDayResponse,
                "GetBloodPressureTimeOfDayResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/measurements/series-batch": {
    get: {
      tags: ["Measurements"],
      summary: "Batched daily series (dashboard fetch coalescing)",
      description:
        "Returns the rollup-backed daily series for every requested MeasurementType in ONE response, so the dashboard chart row does a single round-trip instead of one self-fetch per chart. Each per-type series is byte-identical with `GET /api/measurements?aggregate=daily&source=rollup` for the same window. SLEEP_DURATION is not served here (it rides the per-night reconstruction at `/api/measurements/series?kind=sleep`). Auth via cookie or Bearer." +
        `\n\n${SHARED_KINDS_DESCRIPTION}`,
      requestParams: {
        query: seriesBatchQuerySchema,
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Per-type daily series.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                seriesBatchResponse,
                "GetMeasurementsSeriesBatchResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/measurements/series": {
    get: {
      tags: ["Measurements"],
      summary: "Per-kind time series (iOS chart source)",
      description:
        "Maps a camelCase `kind` to the canonical MeasurementType(s) and returns an ordered point series with an explicit `unit` token and a summary `stats` block. `bloodPressure` pairs systolic + diastolic (`secondary`) within ±5 min so one fetch renders the dual-line chart; `sleep` collapses per-stage rows into one per-night point carrying time-asleep in hours (`sleepStages` holds the per-stage breakdown) and is internally capped to 365 days. `glucose` values + `unit` resolve to the user's mg/dL|mmol/L preference. Where a metric has a source-priority ladder (pulse, weight, SpO2, HRV, ...), each day shows the readings of the source the person's ladder picks for that day, so a second provider never blends into or duplicates a day; a metric without a ladder (glucose, body water, bone mass) keeps every source. Auth via cookie or Bearer.",
      requestParams: {
        query: seriesQuerySchema,
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "Resolved series: the single shape for `kind`, `{ series: [...] }` for `kinds`.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.union([seriesResponse, seriesKindsResponse]),
                "GetMeasurementsSeriesResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/measurements": {
    get: {
      tags: ["Measurements"],
      summary: "List measurements",
      description:
        "Filter by type + date range. Response is paged via offset/limit; default limit 100.\n\n" +
        "With `groupBy=day` on a cumulative type the rows are one sum per local day, and `limit` / `offset` page over those days; every returned day is complete, which is why `valueMin` / `valueMax` (a filter on single readings) are refused with 422 beside `groupBy=day`. `type=SLEEP_DURATION` returns one row per night, paged the same way over nights; every night of the page has a row, and `value` is the day's time asleep, the main night plus its naps (the same total `/api/measurements/series?kind=sleep` and the sleep score read), with the main night alone in `mainAsleepMinutes` and the naps in `napCount` / `napAsleepMinutes`; a day whose only sleep is daytime naps carries the naps' minutes and `mainAsleepMinutes: null`. Its `dayKey` is the same day `/api/sleep/night?date=` answers for. On both, `meta.total` counts the days or nights in the filtered window. A day-sum page takes `limit` as asked (up to the list's 5000); a sleep page holds at most 1000 nights, and `meta.limit` echoes the value applied." +
        `\n\n${SHARED_KINDS_DESCRIPTION}`,
      requestParams: {
        query: listMeasurementsSchema,
        header: newerNamesHeader(
          "health-connect.screen-time",
          "the types `SCREEN_TIME`, `SCREEN_TIME_EVENING` and `PHONE_UNLOCKS` when no `type` is given (from the rows, an `aggregate` and `meta.total`)",
          [
            "sleep.pap-nights",
            "`PAP_USAGE`, `PAP_AHI`, `PAP_LEAK` and `PAP_PRESSURE` in the same way",
          ],
        ),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Measurement page.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  measurements: z.array(
                    z.union([measurementResource, aggregatedMeasurementBucket]),
                  ),
                  meta: listMeasurementsMeta,
                }),
                "ListMeasurementsResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      tags: ["Measurements"],
      summary: "Create one measurement (or a small array)",
      description:
        "Single ingest. The body may also be a bare ARRAY of the same objects — the mode the iOS client uses for a combined blood-pressure + pulse or dual-value glucose write — in which case `data` is the array of created rows in request order. Use `/api/measurements/batch` for Apple Health upload streams.\n\n" +
        "Sleep stages by name (since v1.39.1): an object with `type: SLEEP_DURATION`, a `sleepStage` of `IN_BED`, `ASLEEP`, `AWAKE`, `CORE`, `DEEP` or `REM`, and the segment as `startDate` + `endDate` or as `measuredAt` (its end) + `value` (minutes). It is stored and deduplicated exactly as the batch route stores a HealthKit sleep sample, so a bridge can send stages without the HealthKit codepoints. A segment whose `externalId` names one the person deleted in HealthLog answers 410 (`measurement.deleted_in_healthlog`) and stays deleted. Under a `measurements:write` token a segment that was stored before (200) comes back as what the request sent, with the `id`, `source` and `status` of the row: `notes` is null and the fields the request did not carry are absent (since v1.51). See `NamedSleepStageEntry`.\n\n" +
        "Sleep apnea nights (since v1.51): `PAP_USAGE` (minutes), `PAP_AHI` (events/h), `PAP_LEAK` (L/min) and `PAP_PRESSURE` (cmH2O) hold one value per night and source. `measuredAt` is the end of the therapy, and its local day, the day of waking, is the night; the row carries it as `externalId` `pap-night:<YYYY-MM-DD>`. Sending the same night again replaces the value and answers 200, not 409. A stored night keeps its key and its day when the account changes its time zone. A note stays unless the entry brings one, and under a `measurements:write` token a stored note is never replaced. A night the person corrected by hand (`recordingMethod` `MANUAL` on an `EXTERNAL` row) is not written over by such a token: the answer is 200 and names it in `meta.kept`. Such a token reads nothing back about these types: `data` holds what it sent and the row's `id`, never the stored value, note or time. All tokens write as the one source `EXTERNAL`, so of two scripts the last to send a night wins. A night the person moved to another day leaves its old day free, and sending the old day again creates it anew. A night the person deleted answers 409 to a token; inside an array it is left out, named in `meta.skipped`, and the rest is written, with 409 only when nothing is left. Two sources of one night count once, by the source order `sleepApnea` (a hand entry first by default). A night that was never sent is unknown, not a night without the mask; send a usage of 0 only when the device reports it.\n\n" +
        "Also reachable with a narrow `measurements:write` Bearer, which is the supported way to push readings from a scale, a watch bridge or a home-automation rule. That credential is confined to its owner's own record — a request carrying the account selector is refused 403 before any sharing grant is read, however the record is actually shared — and it may not attribute a source at all: rows it writes carry `source: EXTERNAL`, resolved from the credential, so a bridged reading stays distinguishable from a hand-typed one. A body naming ANY source, `MANUAL` included, is refused 422 (`measurement.create.source_not_permitted`). The GET on this same path, and the PUT and DELETE beside it, name no scope and so refuse it — though the rows themselves stay editable by their owner, unlike a connected provider's.",
      parameters: [idempotencyKeyParameter],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: z.union([
              createMeasurementSchema,
              sleepStageEntrySchema.meta({
                id: "NamedSleepStageEntry",
                description:
                  "One sleep-stage segment with the stage named (since v1.39.1), for a bridge that does not speak HealthKit. Chosen whenever the object carries a string `sleepStage`. `type` is `SLEEP_DURATION`. The segment is either `startDate` + `endDate`, or `measuredAt` (its END) + `value` (its length in minutes); a `value` sent beside the dates must agree with them to within a minute. Stored as the batch route stores a HealthKit sleep sample: value in minutes, `measuredAt` at the end, the stage in `sleepStage`. Without an `externalId` the server derives one from the stage and both instants, so sending the same segment again is a `duplicate`, and a segment whose start moved is `updated` rather than added.",
              }),
              z.array(createMeasurementSchema),
            ]),
          },
        },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(
          "Refused: the body holds a kind of measurement that belongs to a section the grant does not open, such as `MINDFUL_MINUTES` under a grant without `mind` (`meta.errorCode` = `sharing.not_permitted`). Nothing of the request is written, the answer is the same whether or not such a value exists, and the grant itself is alive: stay in the record. The same code answers an add-only delegate whose entry would replace a stored one (a `PAP_*` night, a sleep stage) or bring back a deleted one; that needs MANAGE.",
        ),
        "201": {
          description:
            "Created. A single resource for the object body; an array of resources, in request order, for the array body; for a named sleep-stage body, the stored row with `status: inserted`.",
          content: {
            "application/json": {
              // The named-stage result first: it requires `status`, so a
              // plain row falls through to `measurementResource`, while a
              // union that tried the plain row first would read a named-stage
              // answer as a plain row and drop its `status`.
              schema: writtenReadingsEnvelope(
                z.union([
                  namedSleepStageResult,
                  measurementResource,
                  z.array(measurementResource),
                ]),
                "CreateMeasurementResponse",
              ),
            },
          },
        },
        "200": {
          description:
            "Nothing new was added. For a named sleep-stage body the segment was already stored (`status: duplicate`) or a stored one was corrected in place (`status: updated`). For sleep apnea figures (`PAP_*`) every night in the body was stored before and holds the new value or, named in `meta.kept`, the value the person corrected; the answer has the shape of the 201. Every other body answers 201 or an error.",
          content: {
            "application/json": {
              schema: writtenReadingsEnvelope(
                z.union([
                  namedSleepStageResult,
                  measurementResource,
                  z.array(measurementResource),
                ]),
                "NamedSleepStageDuplicateResponse",
              ),
            },
          },
        },
        "409": {
          description:
            "A measurement with this data already exists — the `(userId, type, source, externalId)` dedup index rejected the write. Never for a named sleep-stage body, which answers a re-post with 200 instead.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "410": {
          description:
            "Nothing was written, and a re-post gets the same answer: treat it as final and drop the entry. `meta.errorCode` = `measurement.deleted_in_healthlog` (`meta.reason` = `deleted_in_healthlog`, `meta.id` = the deleted row) when a named sleep-stage `externalId` names an entry the person deleted in HealthLog; `measurement.excluded` (`meta.reason` = `excluded`) when the person keeps the reading's source and metric out of the sync, for every source but `MANUAL`. An array body answers 410 only when every reading in it is kept out; otherwise the kept-out readings are left out of the write and of the answer.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        // After the spread: `stdResponses` carries a generic 422 that would
        // otherwise overwrite this one.
        ...stdResponses,
        ...recordWriteRateLimitResponse,
        "422": {
          description:
            "Validation failed, or (`measurement.create.source_not_permitted`) a narrow `measurements:write` credential named a source — any source. Refused rather than relabelled, so the caller can fix the payload instead of discovering rows it did not ask for.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/measurements/{id}": {
    get: {
      tags: ["Measurements"],
      summary: "Measurement detail",
      description:
        "Single stored row, scoped to the caller. A row owned by another user surfaces as 404 (existence channel sealed), and so does a row the caller's grant does not open: a kind of another section, or HealthLog's own stored readiness (`RECOVERY_SCORE` from `COMPUTED`) under a grant that does not cover the whole record.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Measurement.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                measurementResource,
                "GetMeasurementResponse",
              ),
            },
          },
        },
        "404": {
          description: "Measurement not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Measurements"],
      summary: "Update a measurement",
      description:
        "Edits a row. A value change on a row owned by a connected source is refused with 409 `measurement.update.server_owned_source`; a timestamp collision with an existing row is refused with 409 `measurement.duplicate_timestamp`. A sleep apnea figure (`PAP_*`) keeps its night until `measuredAt` leaves that day; moved to a night with a live value it is refused with the same 409, and a deleted value gives its night up. On a `PAP_*` row of a script (`EXTERNAL`) a changed value or time sets `recordingMethod` to `MANUAL`; a row from a file (`IMPORT`) takes a new time, which sets it too, and refuses a new value with 409 `measurement.update.server_owned_source`. `glucoseContext` corrects the meal context of a `BLOOD_GLUCOSE` reading from any source, and `null` clears it; sent for any other type it is refused with 422 `measurement.update.glucose_context_not_glucose`. A `SLEEP_QUALITY_SELF` row (the night rating) takes another whole level only: a fractional value or a new `measuredAt` is refused with 422 `measurement.update.night_rating`; another night is rated through `PUT /api/sleep/rating`. On a weigh-in openScale posted (`EXTERNAL`, `externalId` `openscale:…`) a changed value or time sets `recordingMethod` to `MANUAL` too, and `POST /api/ingest/openscale` leaves it alone from then on.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: updateMeasurementSchema } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Updated measurement.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                measurementResource,
                "UpdateMeasurementResponse",
              ),
            },
          },
        },
        "404": {
          description: "Measurement not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "Refused: the row comes from a connected source (`meta.errorCode` = `measurement.update.server_owned_source`), or another row already carries this timestamp (`measurement.duplicate_timestamp`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Measurements"],
      summary: "Delete a measurement",
      description:
        "Soft-deletes the row (tombstone) so paired clients can reconcile the deletion. A blood-pressure systolic or diastolic takes the rest of its reading with it: the other half and the pulse with the same source and the identical `measuredAt`, tombstoned in the same transaction with the same `deletedAt`, each with its own `syncVersion` bump. A pulse is deleted on its own.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Deleted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.literal(true) }),
                "DeleteMeasurementResponse",
              ),
            },
          },
        },
        "404": {
          description: "Measurement not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/measurements/batch": {
    post: {
      parameters: [
        idempotencyKeyParameter,
        gzipBodyParameter("measurement.batch", "4 MiB"),
      ],
      requestParams: {
        header: finalReasonsHeader(
          ["unwritable", "malformed_day_total_id"],
          " for a value that is still in Apple Health (`externalId` is a bare UUID or starts with `stats:`, and `source` is absent or `APPLE_HEALTH`; any other entry stays `skipped`)",
        ),
      },
      tags: ["Measurements"],
      summary: "Apple Health batch ingest",
      description:
        "Up to 500 HealthKit entries per call. Idempotent via the `Idempotency-Key` header (replay window 24h). Per-entry status lets the iOS client advance its sync cursor accurately. v1.4.25 W8c adds an optional `deviceType` per entry — feed it from `HKDevice.model` so the cross-source canonical picker can break Apple-Watch-vs-iPhone ties; null/absent stays backward-compatible with v1.4.23 clients.\n\n" +
        "Also reachable with a narrow `measurements:write` Bearer, for a bridge that is not the phone. Such a credential writes only on its owner's own record; its entries are attributed `EXTERNAL` and it may not name a source itself, so an entry carrying one — `MANUAL` and `APPLE_HEALTH` alike — is refused 422 (`measurement.batch.source_not_permitted`). `EXTERNAL` also gives those writes their own `(userId, type, source, externalId)` namespace, so a bridge's ids can never collide with the phone's. The call does not advance the native sync checkpoint — `lastSyncedAt` means the CLIENT delivered what it was holding, and a third-party push is not that.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: batchPayloadSchema } },
      },
      responses: {
        ...idempotentWrite(),
        "200": {
          description: "Batch processed.",
          content: {
            "application/json": {
              schema: dataEnvelope(batchResponse, "BatchMeasurementsResponse"),
            },
          },
        },
        // After the spread: `stdResponses` carries a generic 422 that would
        // otherwise overwrite this one.
        ...stdResponses,
        ...gzipBodyResponses("measurement.batch", "4 MiB"),
        "422": {
          description:
            'The batch exceeded the 500-entry limit (`measurement.batch.too_large`), failed validation (`measurement.batch.invalid`, with every issue under `details.issues`), or (`measurement.batch.source_not_permitted`) carried an entry naming a source, any source, under a narrow `measurements:write` credential. Nothing was written in any of the three cases, and all three are permanent for the batch as sent: resending it unchanged is refused the same way. Which issues belong to an entry: every issue caused by one entry has a `path` that starts `entries.<n>` (the entry\'s index in the request, then the field, e.g. `entries.3.startDate`, or just `entries.4` when the entry is not an object). Those are the only per-entry issues, so a client may drop the named entries and resend the rest. An issue whose `path` is `""` (the body is not an object), `entries` (missing, not an array, or empty) or `syncTrigger` is about the batch itself, and no split recovers it.',
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/measurements/by-external-ids": {
    delete: {
      tags: ["Measurements"],
      summary: "Delete measurements by external ID (iOS deletion-sync)",
      description:
        'Removes the user\'s HealthKit-ingested measurement rows (source `APPLE_HEALTH`) whose externalId is in the request list. With `source: "CLINIC"` it removes vital signs from clinical records instead, by the `externalIds` that `POST /api/labs/fhir-batch` answered. Only app-minted rows are eligible: an externalId that maps to an integration- or manually-sourced row (a colliding externalUUID) is a no-op, never a delete. Rows owned by another user are silently skipped (cross-user 404 guard). Up to 500 externalIds per call.',
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: deleteByExternalIdsRequest },
        },
      },
      responses: {
        "200": {
          description: "Delete batch processed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                deleteByExternalIdsResponse,
                "MeasurementsDeleteByExternalIdsResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/measurements/bulk-delete": {
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Measurements"],
      summary: "Bulk soft-delete measurements",
      description:
        "Soft-deletes (tombstones) up to 200 of the caller's measurement rows in one call, mirroring the single-DELETE contract. Idempotent via the `Idempotency-Key` header; rate-limited `measurements:bulk-delete:<userId>`. Forged / foreign / already-deleted ids are silently skipped — `deleted` is the count of rows actually tombstoned, which includes the rest of any blood-pressure reading a selected systolic or diastolic belongs to (as on the single DELETE). The deletions surface in `/api/sync/changes` as tombstones.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: bulkDeleteMeasurementsRequest },
        },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "200": {
          description: "Bulk delete processed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                bulkDeleteMeasurementsResponse,
                "MeasurementsBulkDeleteResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/measurements/delete-matching": {
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Measurements"],
      summary: "Delete every measurement a filter matches",
      description:
        "The measurement list's \"Delete all matching\". With `preview: true` it answers how many of the caller's live readings the filter matches, of which types, from which sources, and the first and last `measuredAt`; nothing changes. With `expectedCount` it soft-deletes (tombstones) every matching reading on the server, in bounded chunks, and answers `{ deleted }`, which includes the rest of any blood-pressure reading a matched systolic or diastolic belongs to. When the match no longer holds `expectedCount` readings, nothing is deleted and the answer is 409 `measurement.delete-matching.count_changed` with the new `count` in `meta`. Computed scores are never matched. A later sync of a deleted reading is refused as `deleted_in_healthlog`. The record's owner alone: a cookie session or a wildcard token on the caller's own record, or the guardian of a managed profile, who holds its owner's rights. An adult's delegate is refused at every level, MANAGE included (403 `sharing.not_permitted`, with an audit row), because every matched reading is stamped as the person's own deletion; a delegate keeps `POST /api/measurements/bulk-delete`. A narrow token is refused. Idempotent via the `Idempotency-Key` header; rate-limited `measurements:delete-matching:<actorId>`.",
      requestParams: {
        header: newerNamesHeader(
          "health-connect.screen-time",
          "readings of `SCREEN_TIME`, `SCREEN_TIME_EVENING` and `PHONE_UNLOCKS` when no `type` is given (never counted, never deleted: the list did not show them)",
          [
            "sleep.pap-nights",
            "`PAP_USAGE`, `PAP_AHI`, `PAP_LEAK` and `PAP_PRESSURE` in the same way",
          ],
        ),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: deleteMatchingMeasurementsRequest },
        },
      },
      responses: {
        ...idempotentWrite(),
        "403": {
          description: `An adult's delegate, at any level.\n\n${SHARING_NOT_PERMITTED_DESCRIPTION}`,
          content: { "application/json": { schema: errorEnvelope } },
        },
        "200": {
          description:
            "The preview, or `{ deleted }` once the matching readings are deleted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.union([
                  deleteMatchingMeasurementsPreview,
                  bulkDeleteMeasurementsResponse,
                ]),
                "MeasurementsDeleteMatchingResponse",
              ),
            },
          },
        },
        "409": {
          description:
            "The match changed since the preview (`measurement.delete-matching.count_changed`, new `count` in `meta`); nothing was deleted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/measurements/restore": {
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Measurements"],
      summary: "Restore soft-deleted measurements",
      description:
        "Un-tombstones up to 200 of the caller's soft-deleted measurement rows in one call — the delete-Undo counterpart to `/api/measurements/bulk-delete`. Idempotent via the `Idempotency-Key` header; rate-limited `measurements:restore:<userId>`. Forged / foreign / not-deleted ids are silently skipped — `restored` is the count of rows actually un-tombstoned. A blood-pressure systolic or diastolic also restores the rows of its reading that were deleted with it (same source, identical `measuredAt` and `deletedAt`), so naming one half undoes the whole reading; a row deleted at another moment stays deleted. The restored rows re-surface in `/api/sync/changes` as upserts.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: restoreMeasurementsRequest },
        },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "200": {
          description: "Restore processed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                restoreMeasurementsResponse,
                "MeasurementsRestoreResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/sleep/night": {
    get: {
      tags: ["Measurements"],
      summary: "Reconstructed sleep night (hypnogram source, v1.11.5)",
      description:
        "Returns one night's reconstructed sleep session for the phase-progression (hypnogram) view: the canonical source's stage segments (each with an absolute start/end), the per-stage breakdown, asleep/in-bed/awake totals, the mid-sleep awakenings count, and same-wake-day naps surfaced separately. Session-clustered, keyed by the local wake day, collapsed to one source via the sleep priority ladder so two sources never overlay. `date` omitted returns the most recent night with a main sleep, however old; later days of naps alone are stepped over and stay reachable by `date`. An account that has only ever napped gets its latest day of naps. Any past date is answered, with no window cut. A read-only view over existing per-stage SLEEP_DURATION rows — no schema, no new measurement type.",
      requestParams: {
        query: z.object({
          date: z
            .string()
            .regex(/^\d{4}-\d{2}-\d{2}$/)
            .optional()
            .describe(
              "Wake-day key (YYYY-MM-DD). Omit for the most recent night with a main sleep.",
            ),
        }),
      },
      responses: {
        "200": {
          description: "Reconstructed night.",
          content: {
            "application/json": {
              schema: dataEnvelope(sleepNightResponse, "SleepNightResponse"),
            },
          },
        },
        ...recordRefusal(MODULE_DISABLED_DESCRIPTION),
        ...stdResponses,
      },
    },
  },
  "/api/sleep/rating": {
    put: {
      tags: ["Measurements"],
      summary: "Rate a night (own sleep quality, v1.51)",
      description:
        "Stores the person's own rating of one night, keyed by its wake day (the key `GET /api/sleep/night?date=` answers for, which returns it as `rating`). One rating per night: a second PUT for the same `date` overwrites the first (200), a first rating answers 201. A delegate with add-only access rates a night that never had a rating; replacing one, or rating a night whose rating was deleted, needs MANAGE (403 `sharing.not_permitted`). Stored as a `SLEEP_QUALITY_SELF` measurement (unit `score`, source `MANUAL`, `externalId` `sleep-rating:<date>`, `measuredAt` the main night's end or noon of the day), so it lists, exports and backs up like any reading and is removed by deleting that reading (`DELETE /api/measurements/{id}`). A night after today in the profile zone is refused (422, `meta.errorCode` `sleep.rating.future_night`), and so is one more than a year back (422, `sleep.rating.too_old`). Cookie session or a full-access token; gated on the sleep module. Feature `sleep.night-rating`.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: putSleepRatingSchema } },
      },
      responses: {
        "200": {
          description: "The night's rating was replaced.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                sleepRatingResponse,
                "PutSleepRatingResponse",
              ),
            },
          },
        },
        "201": {
          description: "The night had no rating; it has one now.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                sleepRatingResponse,
                "CreateSleepRatingResponse",
              ),
            },
          },
        },
        ...recordRefusal(MODULE_DISABLED_DESCRIPTION),
        ...stdResponses,
      },
    },
  },
  "/api/sleep/rhythm": {
    get: {
      tags: ["Measurements"],
      summary: "Sleep rhythm — sleep-debt + chronotype (v1.17.0)",
      description:
        "Returns the two server-authoritative sleep-timing signals the Sleep page + iOS render off the same canonical night reconstruction the Sleep Score uses: the outstanding `sleepDebt` balance over the rolling window (calm `partial` state under the night threshold) and MCTQ `chronotype` (MSF/MSFsc band + social jetlag, `learning` state until enough free-day nights exist). Free vs work nights default to weekend = free in the user's timezone (no work calendar). A read-only view over existing per-stage SLEEP_DURATION rows — no schema, no new measurement type.",
      responses: {
        "200": {
          description: "Sleep-debt + chronotype DTO.",
          content: {
            "application/json": {
              schema: dataEnvelope(sleepRhythmResponse, "SleepRhythmResponse"),
            },
          },
        },
        ...recordRefusal(MODULE_DISABLED_DESCRIPTION),
        ...stdResponses,
      },
    },
  },
};
