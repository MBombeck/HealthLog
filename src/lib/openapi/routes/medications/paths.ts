/**
 * OpenAPI path table — medications CRUD, intake, cadence, compliance, AI extraction.
 *
 * Schema declarations live in `./schemas`; this module is the path orchestrator.
 */
import { z } from "zod/v4";
import type { ZodOpenApiObject } from "zod-openapi";

import { aiExtractionRefusalDescription } from "../ai-extraction-refusals";
import { finalReasonsHeader } from "../final-reasons";
import {
  createMedicationSchema,
  updateMedicationSchema,
  intakeSchema,
  listIntakeEventsSchema,
  createInventoryItemSchema,
  updateInventoryItemSchema,
  injectionSiteEnum,
  intakeAggregateQuerySchema,
  intakeStatusUpdateSchema,
  glp1PostBodySchema,
  glp1DoseChangeDeleteQuerySchema,
  glp1DoseChangePatchSchema,
  bulkDeleteIntakeEventsSchema,
  updateIntakeEventSchema,
  createMedicationCategoryLabelSchema,
  updateMedicationCategoryLabelSchema,
  createMedicationCourseSchema,
  updateMedicationCourseSchema,
} from "@/lib/validations/medication";
import {
  scheduleRevisionCreateSchema,
  scheduleRevisionUpdateSchema,
} from "@/lib/validations/schedule-revision";
import {
  efficacyTargetOverrideSchema,
  medicationEfficacyResponseSchema,
} from "@/lib/validations/medication-efficacy";
import {
  conflictResponse409,
  dataEnvelope,
  errorEnvelope,
  idempotencyKeyParameter,
  idempotentWrite,
  invalidBaseTokenResponse,
  newerNamesHeader,
  recordRefusal,
  recordWriteRateLimitResponse,
  stdResponses,
  listEnvelope,
} from "../shared";
import { isoDateTime } from "@/lib/validations/datetime";
import { medicationBackfillRangeSchema } from "@/lib/validations/medication-backfill";

// Zod 4's `.meta()` returns a NEW instance carrying the id rather than
// annotating in place, so each annotated schema is bound to a const and the
// route table below references that const — a bare call would register nothing.
const setMedicationEfficacyTargetRequest = efficacyTargetOverrideSchema.meta({
  id: "SetMedicationEfficacyTargetRequest",
  description:
    "Set or clear the user's explicit efficacy-target override for a medication. `clear:true` removes the override so the resolver reverts to the derived (ATC class prefix → name inference) target; otherwise pin exactly ONE of `measurementType` (a metric series) / `biomarkerId` (a lab analyte). `userId` is never a field — ownership is narrowed through the medication (and the biomarker for a lab target).",
});

const createMedicationCategoryRequest =
  createMedicationCategoryLabelSchema.meta({
    id: "CreateMedicationCategoryRequest",
    description:
      "v1.40 — name a new medication category. The label is trimmed, 1 to 40 characters, and encrypted at rest.",
  });

const updateMedicationCategoryRequest =
  updateMedicationCategoryLabelSchema.meta({
    id: "UpdateMedicationCategoryRequest",
    description:
      "v1.40 — rename, reorder or hide a custom medication category. At least one field. Hiding (`isActive: false`) removes it from the picker; medications filed under it keep it.",
  });

const categoryKeyPath = z.object({
  key: z.string().describe("`custom:<uuid>`, the category's key."),
});

const medicationEfficacyResponse = medicationEfficacyResponseSchema.meta({
  id: "MedicationEfficacyResponse",
  description:
    "Server-authoritative, strictly-descriptive efficacy view relating a medication to the outcome metric(s)/lab(s) its class is prescribed to move, around its start. Carries the resolved target(s) with their series, the start/dose-change/pause markers, a before/after-start comparison (honest `{present:false}` below the per-side data floor), an adherence lane (cadence-aware per-day rate, never recomputed), an optional conservative level-shift note, and the retarget options. There is NO verdict / score / assessment field by construction — the client renders numbers and neutral connective phrasing only, never a causal or dose-advice claim.",
});
import {
  medicationCourseResource,
  medicationCategoryLabelResource,
  medicationListEntry,
  medicationDetailEntry,
  medicationInventoryItemResource,
  medicationSupplySummaryResource,
  medicationIntakeEventResource,
  recordedIntakeEventResource,
  resolvedSlotsQuery,
  resolvedSlotsResponse,
  medicationBackfillPreviewResponse,
  medicationBackfillResult,
  medicationCadenceResponse,
  medicationComplianceResponse,
  medicationComplianceSummaryEntry,
  medicationComplianceAggregate,
  scheduleRevisionResource,
  scheduleRevisionListResponse,
  medicationExtractRequest,
  medicationExtractionResult,
  medicationListLayoutPutBody,
  medicationListLayoutResult,
  doseHistoryQuery,
  doseHistoryResponse,
  medicationIntakeImportJobStatusResponse,
  medicationDoseHistoryImportResponse,
  todayIntakeEntry,
  complianceDayBucket,
  glp1DetailResponse,
  glp1DoseChange,
  glp1InventoryEvent,
  medicationApiEndpointState,
  medicationApiEndpointEnabled,
  medicationApiEndpointDisabled,
  reminderPhaseConfig,
  medicationSideEffect,
  sideEffectTaxonomy,
} from "./schemas";
import { IMPORT_RATE_LIMIT_DOC } from "@/lib/import/import-rate-limit-policy";
import { phaseConfigSchema } from "@/lib/validations/phase-config";
import {
  createSideEffectSchema,
  listSideEffectsSchema,
} from "@/lib/medications/side-effects/validators";

const phaseConfigPutRequest = phaseConfigSchema.meta({
  id: "ReminderPhaseConfigPutRequest",
  description:
    "The complete phase configuration; every field is required, so this replaces rather than merges. Values are 0..1440 and each carries its own mode.",
});

const createSideEffectRequest = createSideEffectSchema.meta({
  id: "CreateMedicationSideEffectRequest",
  description:
    "Log one side effect. `category` is NOT a field — the server derives it from `entry` through the authoritative taxonomy, and a category sent anyway is dropped rather than refused, so an older client cannot stamp a row with one that contradicts its entry. `occurredAt` defaults to now. `notes` is capped at 280 characters and is encrypted at rest.",
});

const listSideEffectsQuery = listSideEffectsSchema.meta({
  id: "ListMedicationSideEffectsQuery",
  description:
    "Window and cap for the side-effect list. `from` is inclusive and `to` is EXCLUSIVE — an asymmetry worth reading before paging on it. `limit` is 1..200, default 50.",
});

const bulkDeleteIntakeRequest = bulkDeleteIntakeEventsSchema.meta({
  id: "BulkDeleteMedicationIntakeRequest",
  description:
    "The intake events to tombstone, 1..500 ids. Ids that do not belong to this medication AND this record are silently DROPPED rather than refused, so a partial match succeeds with a lower `deleted` count than the ids sent.",
});

// ── Bulk intake backfill (iOS SyncMode) — mirrors the route's
// `bulkPayloadSchema` / `bulkEntrySchema` and the batch-envelope response.
const bulkIntakeEntry = z
  .object({
    medicationId: z.string().min(1),
    scheduledFor: isoDateTime()
      .optional()
      .describe(
        "ISO instant; defaults to `takenAt` then now() when omitted. On a take the same rule as `POST /api/medications/{id}/intake`: A take that names a real slot of the medication counts for it when the slot lies behind the take (however late), when it is at most 60 minutes ahead of it (a 20:00 dose taken at 19:30 counts for 20:00, whatever its window), or when the take sits inside the slot's window, from its early grace on. A slot further ahead does not bind: the take answers the slot its own time falls into, or none. For a dose that is not open yet, send `forceSlotInstant`.",
      ),
    takenAt: isoDateTime()
      .optional()
      .describe("ISO instant of the take; omit + `skipped:false` = pending."),
    skipped: z.boolean().optional().describe("Default false."),
    idempotencyKey: z.string().min(1).max(128).optional(),
    injectionSite: injectionSiteEnum
      .optional()
      .describe(
        "Per-entry injection site; a disallowed site marks THIS entry skipped without failing the batch.",
      ),
    forceSlotInstant: isoDateTime()
      .optional()
      .describe(
        "Pin a taken entry onto a named real scheduled slot; ignored on non-taken entries.",
      ),
    doseTaken: z
      .string()
      .trim()
      .min(1)
      .max(50)
      .optional()
      .describe("Per-entry dose override; persisted only on a taken entry."),
    source: z
      .literal("APPLE_HEALTH")
      .optional()
      .describe(
        "v1.28 — Apple Health dose-event import. Must be supplied together with `externalId`, and may only target a medication mirrored from Apple Health (else the whole batch 422s).",
      ),
    externalId: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .optional()
      .describe(
        "The HealthKit dose-event UUID. Drives the idempotent re-sync dedup (first-write-wins per Apple dose). Must be stable across app restarts — an object description or memory address (`<Class: 0x…>`, `0x12ab34cd`) is a new value on every launch; such an entry is `skipped` with reason `unstable_external_id` while the rest of the batch still lands.",
      ),
  })
  .meta({
    id: "BulkMedicationIntakeEntry",
    description:
      "One bulk medication-intake entry. `source` + `externalId` are both-or-neither.",
  });

const bulkIntakePayload = z
  .object({
    entries: z.array(bulkIntakeEntry).min(1).max(500),
    syncTrigger: z
      .enum(["foreground", "background", "push", "manual", "backfill"])
      .optional()
      .describe(
        "Diagnostic-only, the same field `POST /api/measurements/batch` takes (since v1.42.4): what woke the client for this sync. `backfill` (v1.43, only when `features.syncTriggerBackfill` is `true`) marks a history catch-up, which moves only the `MEDICATION_DOSE` entry's `lastBackfillAt` and leaves its live stamps and the sync checkpoint alone. When the batch brings at least one new or changed entry with `source: \"APPLE_HEALTH\"` (`inserted` or `updated`), it is recorded on the `MEDICATION_DOSE` entry of `metricFreshness` in `GET /api/integrations/healthkit` as `lastTrigger`, and a `background` value also dates its `lastBackgroundAt`. Since v1.45 a batch whose Apple Health entries are all `duplicate` moves only that entry's `lastSeenDuplicateAt`. It changes no dose row. Optional; omitted records a null trigger.",
      ),
  })
  .meta({
    id: "BulkMedicationIntakeRequest",
    description:
      "iOS SyncMode bulk intake backfill. 1–500 entries per call; idempotent via `Idempotency-Key` and per-entry `idempotencyKey` / `externalId`.",
  });

const bulkIntakeEntryResult = z
  .object({
    index: z.number().int().nonnegative(),
    status: z
      .enum(["inserted", "updated", "duplicate", "alreadyTaken", "skipped"])
      .describe(
        "`inserted`/`updated`/`duplicate` — the row landed (advance the cursor); `duplicate` is an idempotent replay of an entry already stored, and since v1.51 also an Apple Health skip of a dose recorded in HealthLog: the recorded take or skip stays, nothing was written, and `id` is its row. With reason `unwritable` on an `APPLE_HEALTH` entry it is not stored (see `X-HealthLog-Final-Reasons`). An Apple Health entry never answers `alreadyTaken`. An Apple Health take of a dose already taken in HealthLog answers `updated` and since v1.51 only adds its `externalId`; the recorded `takenAt` and `takenVia` stay. That needs a `scheduledFor` naming the slot, or a time within five minutes of the recorded take; any other unscheduled Apple Health take is a dose of its own (`inserted`). A dose the phone reported deleted through `DELETE /api/medications/intake/by-external-ids` is the other case: posted again, it is back in Apple Health and lands as a new dose (`inserted`). `alreadyTaken` — the slot already holds a take recorded by another writer or another key, and this entry was a take or a skip: no dose was added, no stock consumed or refunded; `intake` is the recorded row, `takenAt` and `takenVia` say when and how it was taken. Since v1.51 a take that repeats one only Apple Health had recorded makes the dose HealthLog's own: its time stays, `takenVia` becomes this writer's, and deleting it in Apple Health leaves it. Advance the cursor and warn before a second dose. `skipped` — not stored; see `reason`. Since v1.49.0 that includes the re-post of an Apple Health dose (`externalId`) the person deleted in HealthLog, `deleted_in_healthlog`: it stays deleted, nothing was written and no stock was taken.",
      ),
    reason: z
      .string()
      .optional()
      .describe(
        "Why a `skipped` entry was not stored. Among others: `deleted_in_healthlog` (since v1.49.0) for the re-post of a dose the person deleted in HealthLog, `medication_not_found`, `unstable_external_id`, `force_slot_invalid`, `force_slot_occupied`, `injection_site_not_allowed`, `idempotency_key_reused` (v1.51.0, the key already names a dose of another medication), and (v1.42.0) `intake_not_tracked` for an entry against a medication kept as a record only (`trackIntake: false`), the per-entry form of `medication.intake.notTracked`. A skip is final: resending the entry gives the same answer.",
      ),
    id: z.string().optional().describe("The landed row id (absent on skips)."),
    syncVersion: z
      .number()
      .int()
      .optional()
      .describe(
        "The landed row's version after the batch settled (absent on skips). Send it as `expectedSyncVersion` to undo the entry; a row changed since answers 409 `medications.intake.changedSinceSeen`. The `intake` row on `alreadyTaken` carries the same value.",
      ),
    intake: medicationIntakeEventResource
      .optional()
      .describe("On `alreadyTaken`: the recorded row the slot already holds."),
    takenAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "On `alreadyTaken`, and since v1.49.0 on a `force_slot_occupied` skip: when the take that holds the slot was recorded. Since v1.51.0 always set on that skip: only a recorded take refuses a pin.",
      ),
    takenVia: z
      .enum([
        "WEB",
        "APP",
        "INTEGRATION",
        "TELEGRAM",
        "APPLE_HEALTH",
        "IMPORT",
        "AUTO",
      ])
      .nullable()
      .optional()
      .describe(
        "On `alreadyTaken`, and since v1.49.0 on a `force_slot_occupied` skip: where the slot's take came from (null for takes before migration 0515).",
      ),
    slotInstant: isoDateTime()
      .nullable()
      .describe(
        "Since v1.49.0, on every entry. The canonical slot the entry's row is on, as `POST /api/medications/{id}/intake` answers it: the slot a take or skip bound to (by its window, a named `scheduledFor` or a `forceSlotInstant` pin), and on `alreadyTaken` the slot of the recorded take. Null for a row on no slot (an ad-hoc take, an extra dose) and for an entry that stored nothing; a `force_slot_occupied` skip names the slot it was refused. An entry answered by a row it did not write (`duplicate`) reads the slot off that row. The device that sent the batch gets no silent `MEDICATION_INTAKE_SYNC` for it; this field is its answer.",
      ),
  })
  .meta({ id: "BulkMedicationIntakeEntryResult" });

const bulkIntakeResponse = z
  .object({
    processed: z.number().int().nonnegative(),
    inserted: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    duplicates: z.number().int().nonnegative(),
    skipped: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        reason: z.string(),
      }),
    ),
    entries: z.array(bulkIntakeEntryResult),
  })
  .meta({ id: "BulkMedicationIntakeResponse" });

// Two paths poll the identical job-status projection — the per-medication
// import and the account-wide dose-history import (which narrows to a
// `medicationId: null` job through the SAME `readMedicationIntakeImportJob`
// helper). Building the envelope once and reusing the object keeps both
// `200` responses pointing at one `MedicationIntakeImportJobStatusEnvelope`
// component instead of two separately-generated copies.
const medicationIntakeImportJobStatusEnvelope = dataEnvelope(
  medicationIntakeImportJobStatusResponse,
  "MedicationIntakeImportJobStatusEnvelope",
);

// Shared by the create's 201 and its mirror-replay 200: the envelope id is
// registered once.
const createMedicationResponse = dataEnvelope(
  medicationDetailEntry,
  "CreateMedicationResponse",
);

export const medicationPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/medications/intake": {
    get: {
      tags: ["Medications"],
      summary: "Today's doses, or per-day compliance",
      description:
        "Two reads behind one path, chosen by `scope`. `today` lists every dose slot for the current local day across all medications, ordered by slot. `compliance` returns per-day scheduled-versus-taken buckets over the trailing `days`. The `today` scope WRITES before it reads: it projects the pending intake rows for every active schedule whose window opens today and idempotently backfills the missing ones, because a daily schedule has no row to read until the reminder worker reaches the end of its dose window — so a plain read would return an empty morning. The `compliance` scope is cached per (record, days, timezone). v1.49.0: the `today` scope answers with an `ETag`, a hash of the exact body, which changes on any change to the rows (an edit, a new row, a tombstoned row that leaves the list, a dose whose resolved state moved with the clock) and on nothing else; a request whose `If-None-Match` names it answers 304 with no body, so a client confirms its cached rows in one round trip. Delegable at READ level over the `medications` section. Not module-gated. Cookie or Bearer auth.",
      requestParams: {
        query: intakeAggregateQuerySchema,
        header: z.object({
          "if-none-match": z.string().optional().meta({
            description:
              "`scope=today` only: the `ETag` of the rows the client holds. A match answers 304.",
          }),
        }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "`TodayIntakeEntry[]` for `scope=today`, `MedicationComplianceDayBucket[]` for `scope=compliance`. The array is the whole payload — there is no wrapper object inside `data`. `scope=today` carries `ETag`, `HealthLog-As-Of` and `Cache-Control: private, no-cache`.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.union([
                  z.array(todayIntakeEntry),
                  z.array(complianceDayBucket),
                ]),
                "MedicationIntakeAggregateEnvelope",
              ),
            },
          },
          headers: {
            ETag: {
              description:
                "`scope=today` only: the strong content tag of the body, for `If-None-Match`.",
              schema: { type: "string" as const },
            },
            "HealthLog-As-Of": {
              description:
                "v1.49.0, `scope=today` only: the server instant the rows were read at (ISO 8601, UTC, milliseconds). Compare it with `asOf` of a `MEDICATION_INTAKE_RECORDED` push: a push newer than the list holds a change the list does not show yet. A header, not a body field, so it does not move the `ETag`.",
              schema: { type: "string" as const, format: "date-time" },
            },
          },
        },
        "304": {
          description:
            "`scope=today` only: the rows are unchanged since the `If-None-Match` ETag. No body; the `ETag` is repeated, and `HealthLog-As-Of` names the instant they were confirmed current.",
          headers: {
            ETag: {
              description: "The same tag as the request's `If-None-Match`.",
              schema: { type: "string" as const },
            },
            "HealthLog-As-Of": {
              description:
                "The server instant the rows were read and found unchanged (ISO 8601, UTC, milliseconds).",
              schema: { type: "string" as const, format: "date-time" },
            },
          },
        },
        "422": {
          description:
            "The query failed validation — a missing or unknown `scope`, or a `days` outside 1..365. Multi-issue envelope; an audit breadcrumb is filed under the RECORD as `medications.intake.list.validation-failed` with the issue messages stripped of echoed input.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
        "429": stdResponses["429"],
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Mark a dose taken, skipped or snoozed",
      description:
        "Updates one intake event by id and returns the full row. Since v1.51 a `taken` on a dose that already holds a recorded take changes nothing: the answer is that row with `alreadyTaken: true`, as on `POST /api/medications/{id}/intake`, so a second device never moves the time of the first one's take. Offer no undo for it. Exceptions: an `injectionSite` sent without a `takenAt` is added to the recorded take, and a `forceSlotInstant` moves it to that slot (422 on a slot that holds a take the person recorded, its own included; a skip, a missed dose or an automatic take there is replaced). A recorded time is corrected through `PUT /api/medications/{id}/intake/{eventId}`. A skipped, missed or automatically recorded dose becomes taken as before, and an automatically recorded one becomes skipped. Since v1.51 a `skipped` also leaves a recorded take alone and answers `alreadyTaken: true`, because its sender may not know the take. It replaces the take only when `expectedSyncVersion` names the take's version, or as the undo of a take that had replaced a skip: nothing was written since, and `takenAt`, here the moment of the tap, is later than the take reached the server. A skip without `takenAt`, tapped before that, or by a clock more than a minute ahead leaves the take: name the version to be sure. The `Idempotency-Key` of a take or skip is kept with the dose since v1.51, and for `tombstoneRetentionDays` (`GET /api/sync/state`) after another outcome replaced it: a repeat until then writes nothing and answers `alreadyTaken: false` (within 24 hours the first answer, after that the row as it stands), and `expectedIdempotencyKey` on the delete names it while the row holds that write. A `taken` toggle re-runs slot attribution, so an off-window or edited take re-binds to the right slot instead of leaving `scheduledFor` stale — and when it re-binds to a DIFFERENT slot the source row is tombstoned and the dose converges onto the target slot, which means the returned row's `id` can differ from the `intakeId` that was sent. Inventory is consumed exactly once on a genuine transition into taken and refunded on the way out. A `snoozed` toggle writes the deferral onto the MEDICATION, deferring every pending dose of it. Two transitions are refused for a DELEGATE and stay open to the owner: snoozing, because the field is unbounded and every surface that exists to make delegation visible would describe years of silenced reminders as `marked a dose`; and flipping an already-resolved event, because marking an open dose is a contribution while changing a decision the owner already recorded is an edit. Delegable at WRITE level over the `medications` section, and the owner is notified when somebody else marks their dose. Cookie or Bearer auth.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: intakeStatusUpdateSchema },
        },
      },
      responses: {
        "409": {
          description:
            "`medications.intake.changedSinceSeen`: `expectedSyncVersion` names an older version, nothing was written. Without an `errorCode` and with `X-Idempotent-Replay: false`: a request under the same `Idempotency-Key` is still running, retry shortly.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(
          "Refused: a delegate tried to snooze, or to change a dose the owner had already recorded as taken or skipped (`meta.errorCode` = `sharing.not_permitted`). Both stay open to the owner, and the attempt is filed on the owner's activity trail.",
        ),
        "200": {
          description:
            "The updated intake event, or the recorded one with `alreadyTaken: true`. On a slot move this is the CONVERGED row, whose id may differ from the requested one.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                recordedIntakeEventResource,
                "MedicationIntakeStatusEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No live intake event with that id for this record — an unknown id, a tombstoned one, and one belonging to another record are indistinguishable.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "422": {
          description:
            "Body validation failed (multi-issue envelope, breadcrumbed as `medications.intake.update.validation-failed`), or `meta.errorCode` = `medications.intake.injection_site.disallowed` when the site is outside the medication's effective allowed set, or `medications.intake.force_slot.invalid` when `forceSlotInstant` is not a real slot of the medication, or `medications.intake.force_slot.occupied` when `forceSlotInstant` names a slot that already holds a take the person recorded, the dose's own included (with `meta.slotInstant`, `meta.takenAt` and `meta.takenVia`), or a take would move onto a slot that already holds a take (nothing changes; the dose stays on its row), or `medications.intake.idempotencyKey.reused` (v1.51.0) when the key already names a dose of another medication, or (v1.42.0) `medication.intake.notTracked` when the event is still open and its medication is kept as a record only (`trackIntake: false`): resolving or snoozing it would record a new dose that is counted nowhere. Correcting an event that is already taken or skipped stays open. The coded refusals carry no issue list — branch on the code.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
        ...recordWriteRateLimitResponse,
      },
    },
  },
  "/api/medications/{id}/glp1": {
    get: {
      tags: ["Medications"],
      summary: "GLP-1 detail — titration, recent injections, supply",
      description:
        "Returns the extras the GLP-1 card variant, the dashboard tile and the doctor-report section read: the full dose-change history, the last twelve injections with their sites, and the running supply math carrying the same low-stock verdict the daily notification uses. Delegable at READ level over the `medications` section, the level `/inventory`, `/side-effects` and `/cadence` ask for the same medication's data — and strictly narrower than the MANAGE-level write the POST on this path already permits. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The GLP-1 detail block.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                glp1DetailResponse,
                "Glp1DetailResponseEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Record a titration step or a legacy stock correction",
      description:
        "The body carries exactly one of `doseChange` or `inventory`; carrying both or neither is refused. `doseChange` writes a titration step with its note encrypted at rest and evicts the medication caches so the card's runway reflects the new daily-dose estimate. `inventory` is DEPRECATED: it appends to the legacy running-sum pen ledger, which reads back only while the medication has no per-container inventory items — new callers register containers through the inventory endpoints instead. Rate-limited 30/min keyed on the ACTOR, so a delegate burns their own allowance and cannot collect a fresh one by switching records. Audits both branches as `medication.glp1.update`. Delegable at MANAGE level over the `medications` section: a titration step is record data and the dose is what the server then acts on.\n\n**`doseChange.clientId` (v1.48.0).** Optional; unique per medication. A create whose `clientId` names a stored step returns that step with **200** and writes nothing, whatever else the body says, so a step two devices hold locally is uploaded once. The `Idempotency-Key` still covers a retry from one device; the client id covers the same step from several.\n\n**The same change entered twice (v1.51.0).** A create that names the dose and unit a stored step already has on the same day in the record's zone, with no other step between the two, returns the stored step with **200**, whatever client id it carries. A note the stored step lacks is added to it; two different notes stay two steps. The answer carries the `id` and the `clientId` of the stored step. Correct or remove a step at `/api/medications/{id}/glp1/dose-changes/{doseChangeId}`.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: glp1PostBodySchema } },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "200": {
          description:
            "The step was already stored, under this `doseChange.clientId` or (since v1.51.0) as the same dose on the same day; the stored one is returned.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ doseChange: glp1DoseChange }),
                "Glp1DoseChangeStoredEnvelope",
              ),
            },
          },
        },
        "201": {
          description:
            "Created. The body carries `doseChange` OR `inventory` — whichever branch the request took — and never both.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.union([
                  z.object({ doseChange: glp1DoseChange }),
                  z.object({ inventory: glp1InventoryEvent }),
                ]),
                "Glp1PostResponseEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "410": {
          description:
            "`glp1.doseChange.deleted`: the dose step under this `clientId` was removed, so the upload is refused and nothing is written. A client drops its pending copy of the step.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/api-endpoint": {
    get: {
      tags: ["Medications"],
      summary: "Is the per-medication ingest endpoint enabled?",
      description:
        "Presence only: whether any live token carries this medication's ingest scope, and how many. No token, hash or prefix is on this wire — tokens are stored as an HMAC and there is no path back to the plaintext. Answers while the operator has the API switched off globally too: the tokens still exist. NOT delegable: the caller is always resolved as themselves, which is right for a credential surface. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "Whether the endpoint is on.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationApiEndpointState,
                "MedicationApiEndpointStateEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Medications"],
      summary: "Enable or disable the per-medication ingest endpoint",
      description:
        "Enabling mints an API token scoped to `medication:<id>:ingest` and returns the RAW token — the one and only time it is ever returned, because the stored value is an HMAC and cannot be reversed. Read `created` rather than inferring from the token: enabling an already-enabled endpoint answers 200 with `token: null` and `created: false` and mints nothing, so a lost token is recovered by disabling and enabling again, not by re-reading. Disabling revokes every live token carrying the scope and answers a DIFFERENT shape — `revokedTokenCount` instead of `activeTokenCount` — so one decoder for both outcomes will find the key missing. The body is read by hand rather than parsed: `enabled` is true only for the literal boolean, so any other value disables. Minted tokens carry no expiry. Both branches audit. Enabling is refused with 403 while the operator has the API switched off globally; disabling is not. NOT delegable. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: z
              .object({
                enabled: z
                  .boolean()
                  .describe(
                    '`true` — and only the literal boolean true — enables. Anything else, including the string `"true"` and an absent key, disables.',
                  ),
              })
              .meta({ id: "MedicationApiEndpointPutRequest" }),
          },
        },
      },
      responses: {
        "200": {
          description:
            "Either the endpoint was disabled (`MedicationApiEndpointDisabled`), or it was already enabled and nothing was minted (`MedicationApiEndpointEnabled` with `token: null`).",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.union([
                  medicationApiEndpointDisabled,
                  medicationApiEndpointEnabled,
                ]),
                "MedicationApiEndpointPutEnvelope",
              ),
            },
          },
        },
        "201": {
          description:
            "A token was minted. `token` carries the raw `hlk_` value — store it now, it is never shown again.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationApiEndpointEnabled,
                "MedicationApiEndpointCreatedEnvelope",
              ),
            },
          },
        },
        "403": {
          description:
            "The operator has disabled the API globally, so the endpoint cannot be enabled.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Request body exceeds 64 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "422": {
          description:
            "The body was not valid JSON. A single-message envelope with no issue list.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
        "429": stdResponses["429"],
      },
    },
  },
  "/api/medications/{id}/phase-config": {
    get: {
      tags: ["Medications"],
      summary: "Read a medication's reminder phase configuration",
      description:
        "How long each reminder phase runs for this medication. When no row is stored the DEFAULTS are returned rather than a 404 or a null — and the way to tell the two apart is that the defaults carry no `id` and no `medicationId`. Delegable at READ level over the `medications` section. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The stored configuration, or the defaults.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                reminderPhaseConfig,
                "ReminderPhaseConfigEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Medications"],
      summary: "Replace a medication's reminder phase configuration",
      description:
        "Upserts the whole configuration — every field is required, so this replaces rather than merges. The stored row is built field by field from the parsed body rather than spread, so a future schema field cannot land here unnoticed. NOT delegable, unlike the GET beside it: the write resolves the caller as themselves, so a manager can read a shared record's phase configuration and cannot change it. Body capped at 64 KiB. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: phaseConfigPutRequest } },
      },
      responses: {
        "200": {
          description: "The stored configuration, with its row id.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                reminderPhaseConfig,
                "ReminderPhaseConfigSavedEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Reset a medication's reminder phases to the defaults",
      description:
        "Drops the stored row so the GET falls back to the defaults. Idempotent — resetting a medication that has no row succeeds and reports the same thing. NOT delegable, matching the PUT. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description:
            "Reset. The response confirms the write and does not echo the defaults.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ reset: z.literal(true) }),
                "ReminderPhaseConfigResetEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/side-effects": {
    get: {
      tags: ["Medications"],
      summary: "List a medication's side-effect log",
      description:
        "The record's side-effect entries for this medication, newest first, optionally bounded by a window, and in `taxonomy` the entries the medication offers, also while the log is empty. `from` is inclusive and `to` is EXCLUSIVE. Notes are decrypted on read and the ciphertext column never leaves the server. Delegable at READ level over the `medications` section. Cookie or Bearer auth.",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: listSideEffectsQuery,
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "The entries, plus a `meta.total` that counts THIS PAGE rather than the whole log — it is the returned array's length, so it can never exceed `limit`.",
          content: {
            "application/json": {
              schema: listEnvelope(
                z.object({
                  items: z.array(medicationSideEffect),
                  meta: z.object({ total: z.number().int().nonnegative() }),
                  taxonomy: sideEffectTaxonomy,
                }),
                "ListMedicationSideEffectsEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Log a side effect",
      description:
        "Records one entry against the medication. Every entry is taken for every medication, offered in its `taxonomy` or not. `OTHER` needs a note: without one the answer is 422 with `meta.errorCode` `medication.sideEffect.noteRequired`, and nothing is stored. The category is derived server-side from `entry`, so a client cannot stamp a row with one that contradicts it. The note is encrypted at rest. Rate-limited 30/min keyed on the ACTOR, which is the condition this verb was admitted for delegation on: a delegate burns their own allowance rather than locking the owner out of their own log, and cannot collect a fresh one by switching records. Delegable at WRITE level over the `medications` section. Body capped at 64 KiB. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: createSideEffectRequest } },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "201": {
          description: "The created entry, with its note decrypted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationSideEffect,
                "CreateMedicationSideEffectEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 30 side-effect writes in the trailing minute for this ACTOR.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
        "422": stdResponses["422"],
      },
    },
  },
  "/api/medications/{id}/glp1/dose-changes": {
    delete: {
      tags: ["Medications"],
      summary: "Remove one GLP-1 titration step by its client id",
      description:
        "For a step a device removed before its upload answered: the device knows the `clientId` but not the server id, and not whether the step reached the server. Idempotent: removes the step under this `clientId` when one exists, and spends the client id either way, so a create under it that arrives later answers 410 `glp1.doseChange.deleted` and writes nothing. Answers 204 whether or not a step was found. A create that was already past its own check when this delete ran can still land; a client that sees that create answer 200 or 201 sends this delete once more. Audits `medication.glp1.doseChange.delete` when a step was removed. Rate-limited 30/min keyed on the ACTOR, shared with the step's other writes. Delegable at MANAGE level over the `medications` section. Cookie or Bearer auth.",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: glp1DoseChangeDeleteQuerySchema,
      },
      responses: {
        ...recordRefusal(),
        "204": {
          description:
            "The client id is spent, and the step under it, if there was one, is removed. No body.",
        },
        "404": {
          description: "No such medication for this record.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description: "`clientId` is missing or malformed.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/medications/{id}/glp1/dose-changes/{doseChangeId}": {
    patch: {
      tags: ["Medications"],
      summary: "Correct one GLP-1 titration step",
      description:
        "Changes the named fields of one titration step and keeps the rest; `note: null` clears the note, and a new note is encrypted at rest. The client id cannot be changed. Evicts the medication caches, so the runway, the Coach snapshot, the timeline and the doctor report read the corrected step. Rate-limited 30/min keyed on the ACTOR. Audited as `medication.glp1.update` with the changed fields and their previous dose, unit and date (the note is named, not copied). Delegable at MANAGE level over the `medications` section, like the create. Body capped at 16 KiB. Cookie or Bearer auth.",
      requestParams: {
        path: z.object({ id: z.string(), doseChangeId: z.string() }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: glp1DoseChangePatchSchema },
        },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The corrected step.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ doseChange: glp1DoseChange }),
                "Glp1DoseChangePatchEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No such step for this medication and this record. An unknown id, another medication's step and another record's step are indistinguishable.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed: an empty body, a field out of range, or a field that is not part of the correction (the client id among them). The envelope carries every offending issue.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Remove one GLP-1 titration step",
      description:
        "A HARD delete: the step is removed. Its client id is spent with it, so a later create under the same `clientId` answers 410 `glp1.doseChange.deleted` instead of bringing the step back. A step known only by its client id is removed at `DELETE /api/medications/{id}/glp1/dose-changes?clientId=`. The audit row (`medication.glp1.doseChange.delete`) carries the step's dose, unit, date and client id, so the removal is reconstructable from the trail. Rate-limited 30/min keyed on the ACTOR. Delegable at MANAGE level over the `medications` section. Cookie or Bearer auth.",
      requestParams: {
        path: z.object({ id: z.string(), doseChangeId: z.string() }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The step was removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ id: z.string(), deleted: z.literal(true) }),
                "DeleteGlp1DoseChangeEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No such step for this medication and this record. An unknown id, another medication's step and another record's step are indistinguishable.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/side-effects/{logId}": {
    delete: {
      tags: ["Medications"],
      summary: "Remove one side-effect entry",
      description:
        "A HARD delete — the row is removed, not tombstoned, and nothing on the sync feed carries the removal. It is allowed at any time rather than inside a retraction window, deliberately: a side-effect entry is not a clinical record, the account owns it, and a stale mis-entry should never be undeletable. What survives is the audit row, which carries the entry, the severity and the date it happened, so the deletion is reconstructable from the trail even though the row is gone. Delegable at MANAGE level over the `medications` section. Cookie or Bearer auth.",
      requestParams: {
        path: z.object({ id: z.string(), logId: z.string() }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The entry was deleted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ id: z.string(), deleted: z.literal(true) }),
                "DeleteMedicationSideEffectEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No such entry for this medication and this record. An unknown id, another medication's entry and another record's entry are indistinguishable.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/intake/{eventId}": {
    put: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Correct one dose",
      description:
        "Edits a single intake event. Whenever `takenAt` or `skipped` changes, slot attribution is re-run and `scheduledFor` snaps to the matched window — or to the take's own time when it falls in none. `forceSlotInstant` overrides that with a named real slot of this medication; an explicit `null` UNPINS and re-attributes by band, resetting the binding provenance to automatic. A correction that lands on a DIFFERENT slot is not an in-place edit: the original row is tombstoned and the dose is re-created on the corrected slot, so the row id in the response can differ from the `eventId` in the path, and the tombstone rides the sync feed. A `takenAt` before the medication's start date is refused. Since v1.48.0 `injectionSite` sets or clears the dose's site (a site the medication does not allow, or a site on a dose that is not taken, is refused with 422 `medications.intake.injection_site.disallowed`). Tombstoned events 404 rather than resurrect. Delegable at MANAGE level over the `medications` section. Body capped at 64 KiB. Cookie or Bearer auth.",
      requestParams: {
        path: z.object({ id: z.string(), eventId: z.string() }),
      },
      requestBody: {
        required: true,
        content: { "application/json": { schema: updateIntakeEventSchema } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "The corrected event. On a slot move this is the RE-CREATED row, whose id differs from the one in the path.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationIntakeEventResource,
                "UpdateMedicationIntakeEventEnvelope",
              ),
            },
          },
        },
        "409": {
          description:
            "`medications.intake.changedSinceSeen`, only with `expectedSyncVersion` (since v1.51.0): the row changed since the client read it. Nothing was written, no stock moved; re-read the slot. Send the `Idempotency-Key` with it: a repeat of the same edit within 24 hours is then answered with its first answer, not with this. Without an `errorCode` and with `X-Idempotent-Replay: false`: a request under the same key is still running, retry shortly.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "404": {
          description:
            "No live event with that id under this medication and record. An unknown id and an already-tombstoned one are indistinguishable.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "422": {
          description:
            "Body validation failed (multi-issue), or one of three coded refusals: `medications.intake.taken_at.before_start` when the edited take predates the medication's start day in the record's timezone, `medications.intake.force_slot.invalid` when the pinned instant is not a real slot, and `medications.intake.force_slot.occupied` when it is a real slot that already holds another take the person recorded, or when the corrected dose would move onto such a slot (nothing changes; the dose stays where it was; `meta.slotInstant`, `meta.takenAt` and `meta.takenVia` name the slot and the take that holds it). Since v1.51.0 a skip, a missed dose and an automatically recorded one give way to the take.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
        "429": stdResponses["429"],
      },
    },
    delete: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Undo one dose",
      description:
        "Undo is serialised with every take of the slot and re-reads the row under the slot lock. Always send the key of your OWN take as `expectedIdempotencyKey`, beside the `expectedSyncVersion` of your own write's answer, never values read off the row or off an `alreadyTaken` answer: they belong to whoever recorded the dose. So an undo never removes a dose another writer recorded. A SOFT delete: the row stays, `deletedAt` is stamped and the sync counter bumps, so a client that was offline when it happened receives a tombstone keyed on the server id rather than silently keeping the dose forever. Every today, compliance and list read filters tombstones out, so it is invisible from here on. The inventory stamp is REFUNDED — undoing a dose puts the units back in the container — and the day's compliance rollup is recomputed, dropping the row entirely when the day now holds nothing. Undoing the single live dose of a one-shot medication reactivates that medication so the lists and the worker pick it back up. Re-deleting is harmless. Delegable at MANAGE level over the `medications` section. Cookie or Bearer auth.",
      requestParams: {
        path: z.object({ id: z.string(), eventId: z.string() }),
        query: z.object({
          expectedSyncVersion: z
            .string()
            .regex(/^\d{1,9}$/)
            .optional()
            .describe(
              "The row's `syncVersion` as this client last saw it (the take's response carries it). When the row has changed since, the undo is refused with 409 and nothing is deleted. Sent but not a whole number from 0 (e.g. `-1`, `1.5`, empty): 422 `medications.intake.invalidPrecondition`, nothing deleted.",
            ),
          expectedIdempotencyKey: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe(
              "The idempotency key of the take this client recorded. When the row carries another key it holds someone else's take (a take that answered `alreadyTaken` keeps the first writer's key), so the undo is refused with 409. Sent but empty or over 128 characters: 422 `medications.intake.invalidPrecondition`, nothing deleted.",
            ),
        }),
      },
      responses: {
        ...recordRefusal(),
        "409": {
          description:
            "`medications.intake.changedSinceSeen`: the row changed since the client read it, or holds another writer's take. Nothing was deleted; re-read the slot. Since v1.51.0 a repeat under the same `Idempotency-Key` within 24 hours gets its first answer. Without an `errorCode` and with `X-Idempotent-Replay: false`: a request under the same key is still running, retry shortly.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "200": {
          description: "The dose was tombstoned and its inventory refunded.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.literal(true) }),
                "DeleteMedicationIntakeEventEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No event with that id under this medication and record.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "`medications.intake.invalidPrecondition`: `expectedSyncVersion` or `expectedIdempotencyKey` was sent but is not readable. Nothing was deleted; an absent precondition is allowed, a broken one never skips the check.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/medications/{id}/intake/bulk-delete": {
    post: {
      tags: ["Medications"],
      summary: "Undo several doses at once",
      description:
        "Tombstones up to 500 named intake events in one call, so a multi-select in the history preview does not fire N concurrent deletes. Ids are matched against THIS medication and THIS record; anything else is silently dropped rather than refused, so a partial match succeeds with a lower `deleted` count than the number of ids sent, and an id leaked from another medication's history deletes nothing. Every stamped row's inventory consumption is refunded before the sweep, and the compliance rollup is recomputed once per affected day rather than once per event. A POST rather than a DELETE because the ids ride a body. Re-posting already-tombstoned ids counts zero. Rate-limited 30/min keyed on the ACTOR. Delegable at MANAGE level over the `medications` section. Body capped at 256 KiB. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: { "application/json": { schema: bulkDeleteIntakeRequest } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "`deleted` is the REAL tombstone count, which can be lower than the ids sent — and is 0 when none matched, which is a success rather than a 404.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.number().int().nonnegative() }),
                "BulkDeleteMedicationIntakeEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 30 bulk deletes in the trailing minute for this ACTOR.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
        "422": stdResponses["422"],
      },
    },
  },
  "/api/medications/{id}/intake/purge": {
    delete: {
      tags: ["Medications"],
      summary: "Clear a medication's whole intake history",
      description:
        "Tombstones EVERY live intake event for this medication in one call, and deletes its compliance rollup rows outright. The rollups are the only hard deletion and they are recomputable, so nothing that cannot be rebuilt is destroyed: the intake rows stay with `deletedAt` set, which is what lets the sync feed emit a tombstone per row to a client that was offline. That was not always true — this was the one destructive verb in the family with nothing to reconstruct from, and a purge fired by mistake was final and invisible to sync. Deliberately does NOT refund inventory, unlike the single and bulk deletes: those mean `I did not take that dose` and put the units back, while a purge wipes a history as bookkeeping, and refunding every dose ever taken would inflate the current container count instead. A second purge counts zero. There is no confirmation step on the wire. Delegable at MANAGE level over the `medications` section. Cookie or Bearer auth.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "`count` is how many live events were tombstoned.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  purged: z.literal(true),
                  count: z.number().int().nonnegative(),
                }),
                "PurgeMedicationIntakeEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/intake/import": {
    post: {
      tags: ["Medications"],
      summary: "Import a dose history for one medication",
      description:
        "Accepts 1..1000 `{ datum, uhrzeit }` rows and enqueues a background import, answering 202 with a job id and the URL to poll. The body may be the bare array or an object carrying one — the first array-valued property is taken. Identity comes from the INSTANT, which is also the grain the database enforces, so a re-import of the same file dedups. Since v1.51.0 an import sent with a session brings back the doses it holds that were deleted before it was submitted. One sent with a Bearer token leaves every deleted dose deleted and counts it as `already_recorded`. The key was not always the instant: an optional third field decided the replay key while presenting itself as a quantity, and a file that repeated one value down that column collapsed a month of history onto a single key. The field is gone from the contract rather than accepted-and-ignored, and a payload still carrying it imports unchanged. Timestamps are bounded on the FUTURE side only — importing years of history is the point, so the past side is open back to 1900. Only one import may run per medication at a time. Rate-limited 60/min keyed on the ACTOR. Delegable at MANAGE level over the `medications` section: the import is additive with duplicates skipped, every written row tombstones, and the `IMPORT` provenance it stamps stays true under delegation because it describes where the data came from and not who typed it. Body capped at 1 MiB. Cookie or Bearer auth.",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: z.object({
          dryRun: z
            .enum(["1", "true"])
            .optional()
            .describe(
              "Since v1.51.0: validates the rows and answers 200 with `repeatsEarlierImport` without importing anything.",
            ),
        }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: z
              .array(
                z.object({
                  datum: z
                    .string()
                    .describe("`YYYY-MM-DD`. Strict; no other form parses."),
                  uhrzeit: z
                    .string()
                    .describe(
                      "`HH:MM:SS`. Strict; no other form parses. The pair is read in the record owner's time zone.",
                    ),
                }),
              )
              .min(1)
              .max(1000)
              .meta({
                id: "MedicationIntakeImportRequest",
                description:
                  "The rows to import. May also be sent wrapped in an object, in which case the first array-valued property is used. Unrecognised per-row keys are dropped rather than refused. The pair must be a real calendar instant — 31 February is refused — and must not be in the future.",
              }),
          },
        },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "With `dryRun` only. `repeatsEarlierImport` is true when most of these doses are already stored hours off, at the times an earlier version read in the server's time zone, and at least one is not stored at its right time: importing then stores doses a second time. It is a warning, never a refusal.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ repeatsEarlierImport: z.boolean() }),
                "MedicationIntakeImportDryRunEnvelope",
              ),
            },
          },
        },
        "202": {
          description:
            "Accepted and enqueued. Nothing is imported yet: poll `statusUrl` for progress and the per-row skip reasons.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  jobId: z.string(),
                  status: z.literal("queued"),
                  statusUrl: z.string(),
                }),
                "MedicationIntakeImportAcceptedEnvelope",
              ),
            },
          },
        },
        "409": {
          description:
            "An import for this medication is already running. Wait for it rather than retrying.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "422": {
          description:
            "The payload did not parse. Multi-issue envelope with `meta.errorCode` = `medication.intake.import.invalid_format`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 60 import submissions in the trailing minute for this ACTOR.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "503": {
          description:
            "The background worker is not available, so nothing was enqueued. Retry later.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "404": {
          description: "Medication not found (or owned by another account).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "401": stdResponses["401"],
      },
    },
  },
  "/api/medications/intake/bulk": {
    post: {
      parameters: [idempotencyKeyParameter],
      requestParams: {
        header: finalReasonsHeader(
          ["unwritable"],
          ", for an entry with `source: APPLE_HEALTH` only (any other dose is `skipped` for every client)",
        ),
      },
      tags: ["Medications"],
      summary: "Bulk medication-intake backfill (iOS SyncMode)",
      description:
        "Up to 500 intake entries per call, mirroring the mood-entries bulk envelope so the iOS sync engine reuses one retry/cursor path. Idempotent via the `Idempotency-Key` header plus per-entry `idempotencyKey` / `externalId`. Per-entry status (`inserted` / `updated` / `duplicate` / `skipped`) lets the client advance its cursor. `skipped` is final (`unwritable`: the database refused the dose). A write that fails for a reason that may pass (a lock, a timeout, a lost connection) fails the whole request with a 500: send it again, under the same `Idempotency-Key`; what had landed by then is recognised and not stored twice. Rate-limited 60/min/user. An `APPLE_HEALTH` entry must carry `externalId` and target a medication mirrored from Apple Health, else the whole batch 422s (`meta.errorCode = medications.intake.bulk.apple_health_not_mirrored`); an over-size batch 422s (`medications.intake.bulk.too_large`); a malformed body 422s (`medications.intake.bulk.invalid`).",
      requestBody: {
        required: true,
        content: { "application/json": { schema: bulkIntakePayload } },
      },
      responses: {
        ...idempotentWrite(),
        "200": {
          description: "Batch processed (always 200 on a well-formed body).",
          content: {
            "application/json": {
              schema: dataEnvelope(
                bulkIntakeResponse,
                "BulkMedicationIntakeResponseEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications": {
    get: {
      tags: ["Medications"],
      summary: "List medications for the calling user",
      description:
        "Returns every medication owned by the caller (active + paused), ordered by `createdAt DESC`. Each row carries its nested `schedules`, the joined clinical `category`, the latest non-skipped `lastTakenAt`, and the count of today's actioned intake events (`todayEventCount`). The response is cached server-side for 60 s per user; writes flush the cache.",
      requestParams: {
        header: newerNamesHeader(
          "medication.topical",
          "`TOPICAL` (`deliveryForm` is `OTHER`) and the dose unit `applications` (worded in the response language)",
        ),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Medication list.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.array(medicationListEntry),
                "ListMedicationsResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Create a medication with at least one schedule",
      description:
        "Validates the body against `CreateMedicationRequest`, applies the v1.5 cross-field invariants (one-shot consistency, recurring default `FREQ=DAILY`, `timesOfDay` dual-write), and creates the medication + its schedules in a single Prisma write. Audits as `medication.create`. v1.28 — a mirror create (`externalSource` + `externalId`) re-posting a pair the caller already holds returns the existing medication with 200 instead of a duplicate. v1.32.25 — a NEW mirror create is refused with 422 (`meta.errorCode = medications.mirror.limit_exceeded`) once the caller already holds 30 medications mirrored from the same external source; an idempotent re-post of a medication already mirrored is unaffected, and native creates are never gated. v1.40 — `category` may be the key of one of the caller's own categories; any other `custom:` key is 422 `medications.category.unknown`.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: createMedicationSchema } },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "201": {
          description: "Created medication with its schedules.",
          content: {
            "application/json": { schema: createMedicationResponse },
          },
        },
        "200": {
          description:
            "A mirror create re-posting an `(externalSource, externalId)` pair the caller already holds: the existing medication, nothing written.",
          content: {
            "application/json": { schema: createMedicationResponse },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/categories": {
    get: {
      tags: ["Medications"],
      summary: "List the record's own medication categories",
      description:
        "v1.40 (#1041) — every custom category of the record, hidden ones included, in picker order (`sortOrder`, then creation), each with the number of medications filed under it. The built-in categories are not listed; they are the fixed values of `MedicationCategory`. Delegable at READ level over the `medications` section.",
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The custom categories.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  categories: z.array(medicationCategoryLabelResource),
                }),
                "ListMedicationCategoriesResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Create a custom medication category",
      description:
        "v1.40 (#1041) — mints a `custom:<uuid>` key and stores the label encrypted. At most 20 per account, hidden ones included: one more is 422 `medications.category.limitReached`; an invalid body is 422 `medications.category.invalid`. Rate-limited 30/min keyed on the actor. Delegable at MANAGE level over the `medications` section. The label never reaches an audit row.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: createMedicationCategoryRequest },
        },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "201": {
          description: "The new category.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationCategoryLabelResource,
                "CreateMedicationCategoryResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/categories/{key}": {
    patch: {
      tags: ["Medications"],
      summary: "Rename, reorder or hide a custom medication category",
      description:
        "v1.40 (#1041) — field-by-field update of one of the record's own categories. Another account's key, or a built-in value, is 404. Owner-only: not delegable, refused under a record switch. Rate-limited 30/min.",
      requestParams: { path: categoryKeyPath },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: updateMedicationCategoryRequest },
        },
      },
      responses: {
        "200": {
          description: "The updated category.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationCategoryLabelResource,
                "UpdateMedicationCategoryResponse",
              ),
            },
          },
        },
        "404": {
          description: "Not one of the record's own categories.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Delete a custom medication category",
      description:
        "v1.40 (#1041) — deletes the category and, in the same transaction, moves every medication filed under it to OTHER; `movedCount` says how many moved. No medication is left pointing at a key that no longer exists. Another account's key, or a built-in value, is 404. Owner-only: not delegable, refused under a record switch.",
      requestParams: { path: categoryKeyPath },
      responses: {
        "200": {
          description: "Deleted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  key: z.string(),
                  movedCount: z
                    .number()
                    .int()
                    .nonnegative()
                    .describe("Medications moved to OTHER."),
                }),
                "DeleteMedicationCategoryResponse",
              ),
            },
          },
        },
        "404": {
          description: "Not one of the record's own categories.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/courses": {
    get: {
      tags: ["Medications"],
      summary: "Read a medication's courses",
      description:
        "v1.40 (#1024) — the same resolved course fields the list and detail reads carry. Readable by the record's owner and by any delegate whose grant opens its medications.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "The courses.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  courses: z.array(medicationCourseResource),
                  courseCount: z.number().int(),
                  previousCourseEndedOn: z.iso.date().nullable(),
                  canStartCourse: z.boolean(),
                }),
                "MedicationCoursesResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or another user's).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Start a course",
      description:
        "v1.40 (#1024) — adds a course and, in the same transaction, rewrites the medication's `startsOn`/`endsOn` to the latest course, so reminders and `intakeActionable` follow with no further write. Refusals: 422 `medications.course.overlap`, `medications.course.currentOpen`, `medications.course.oneShot`, `medications.course.invalidRange`, `medications.course.invalid` (body). The record's owner, or the guardian of a managed profile (#1408); an adult's delegate is refused with 403 at every level.",
      requestParams: { path: z.object({ id: z.string() }) },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: createMedicationCourseSchema },
        },
      },
      responses: {
        ...idempotentWrite(),
        "201": {
          description: "The new course.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  id: z.string(),
                  startsOn: z.iso.date(),
                  endsOn: z.iso.date().nullable(),
                }),
                "CreateMedicationCourseResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or another user's).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/courses/end": {
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "End the running course now",
      description:
        "#1280 — \"End course\". No body. The running course's last day becomes today on the person's clock and the moment is stored as its `endedAt`: a dose slot later today is not due, not reminded and not expected by compliance, a dose taken earlier today still counts, and `courseStatus` reads ENDED at once. Pending placeholders for slots at or after the moment are removed (tombstoned for sync). A medication with no dates gets the course its window describes, from creation to today. An end date set through `PUT /api/medications/{id}` or the course editor keeps meaning the whole day; only this action ends a course at an instant. Refused with 409 `medications.course.notRunning` while no course is running — the rule the reads publish as `canEndCourse`. The record's owner, or a delegate whose grant manages the record's medications (the level of the medication's PUT); any other delegate is refused with 403.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...idempotentWrite(),
        "200": {
          description: "The medication's window after ending.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  startsOn: z.iso.date().nullable(),
                  endsOn: z.iso.date().nullable(),
                  endedAt: isoDateTime().nullable(),
                }),
                "EndMedicationCourseResponse",
              ),
            },
          },
        },
        "404": {
          description:
            "Medication not found (`medications.course.notFound`), or another user's.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "No course is running now (`medications.course.notRunning`): it has ended already or has not started.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/courses/{courseId}": {
    patch: {
      tags: ["Medications"],
      summary: "Edit a course",
      description:
        "v1.40 (#1024) — field by field; the medication's window is re-projected in the same transaction. Same refusals and the same callers as the create.",
      requestParams: {
        path: z.object({ id: z.string(), courseId: z.string() }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: updateMedicationCourseSchema },
        },
      },
      responses: {
        "200": {
          description: "The edited course.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  id: z.string(),
                  startsOn: z.iso.date(),
                  endsOn: z.iso.date().nullable(),
                }),
                "UpdateMedicationCourseResponse",
              ),
            },
          },
        },
        "404": {
          description:
            "Course not found (`medications.course.notFound`), or another user's.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Delete a course",
      description:
        "v1.40 (#1024) — deletes the course and re-projects the medication's window. Deleting the only course makes the medication continuous again (both window columns cleared). Intakes are not touched. Same callers as the create.",
      requestParams: {
        path: z.object({ id: z.string(), courseId: z.string() }),
      },
      responses: {
        "200": {
          description: "Deleted.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ id: z.string(), deleted: z.literal(true) }),
                "DeleteMedicationCourseResponse",
              ),
            },
          },
        },
        "404": {
          description:
            "Course not found (`medications.course.notFound`), or another user's.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
  "/api/medications/layout": {
    get: {
      tags: ["Medications"],
      summary: "Read the calling user's medications list presentation",
      description:
        "Returns the per-user /medications presentation (card/table view + manual order) plus the optimistic-concurrency `updatedAt` token. Falls back to the defaults (cards, empty order) when the user has not customised it. Mirrors the insights-layout contract.",
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "The resolved presentation (custom or default) plus its token.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationListLayoutResult,
                "MedicationListLayoutResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Medications"],
      summary: "Update the calling user's medications list presentation",
      description:
        "Field-scoped update: `view` and `order` are each optional, and whichever the body omits is preserved from the stored blob — a view toggle can never wipe the manual order and vice versa. The normalised presentation plus the advanced `updatedAt` token is returned. Optimistic concurrency (v1.32.21): send `baseUpdatedAt` (the token from a prior read) and the write 409s if the stored blob changed since; omit it for the legacy unconditional write. Invalid bodies return the multi-issue 422 envelope.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: medicationListLayoutPutBody },
        },
      },
      responses: {
        "200": {
          description:
            "Presentation saved; the normalised blob plus the advanced token is echoed back.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationListLayoutResult,
                "MedicationListLayoutSaved",
              ),
            },
          },
        },
        ...conflictResponse409(
          "Medications layout",
          "medication_layout_conflict",
        ),
        ...stdResponses,
        ...invalidBaseTokenResponse,
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Reset the calling user's medications list presentation",
      description:
        "Clears the persisted presentation and returns the defaults (cards, empty order). Idempotent.",
      responses: {
        "200": {
          description: "Presentation reset; the defaults are returned.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationListLayoutResult,
                "MedicationListLayoutReset",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}": {
    get: {
      tags: ["Medications"],
      summary: "Fetch a single medication",
      description:
        "Returns the medication + its schedules + the joined `category`. Cross-user rows surface as 404 (existence channel sealed).",
      requestParams: {
        path: z.object({ id: z.string() }),
        header: newerNamesHeader(
          "medication.topical",
          "`TOPICAL` (`deliveryForm` is `OTHER`) and the dose unit `applications` (worded in the response language)",
        ),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Medication detail.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationDetailEntry,
                "GetMedicationResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Medications"],
      summary: "Replace a medication (partial fields)",
      description:
        "Every field on the body is optional; omitted fields are left untouched. Supplying `schedules` REPLACES the medication's full schedule list (the route deletes existing rows before re-creating). Flipping `active` to false stamps `pausedAt`; flipping back to true clears it. v1.5 invariants on the `schedules` array match `POST /api/medications`. Audits as `medication.update`. v1.40 — an absent `category` leaves the stored one untouched (send it only when the person changed it); a `custom:` key that is not the caller's is 422 `medications.category.unknown`. v1.40 (#1024) — `startsOn`/`endsOn` now edit the latest course (created when there is none); the same course refusals apply (422 `medications.course.*`), and clearing both on a medication with several courses is 422 `medications.course.windowRequired`.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      requestBody: {
        required: true,
        content: { "application/json": { schema: updateMedicationSchema } },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Updated medication.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationDetailEntry,
                "UpdateMedicationResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Delete a medication",
      description:
        "Cascades to the medication's schedules, intake events, dose changes, inventory rows, and side-effect logs. Revokes every API token scoped to `medication:<id>:ingest`. Audits as `medication.delete`. The owner, or the guardian of a managed profile acting inside it; an adult's delegate is refused at every level. The iPhone app up to 1.7.3 (`User-Agent: HealthLog-iOS/<version>`, or one whose version is not plain numbers) sends this call to archive: from it the medication is set inactive exactly as `PUT { active: false }` does, nothing is deleted, the answer is the same and the audit action is `medication.delete.archived`.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      responses: {
        "200": {
          description:
            "Deletion succeeded, or the medication was archived for an iPhone app up to 1.7.3.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.boolean() }),
                "DeleteMedicationResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "Only for the archive an iPhone app up to 1.7.3 asks for: the edit behind it was refused because no course is running to end. `meta.errorCode` = `medications.course.notRunning`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/intake": {
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Log an intake event for a medication",
      description:
        "Records a taken or skipped dose. Idempotent via the `Idempotency-Key` header AND the optional `idempotencyKey` body field (the route walks both paths). Without a key, a dose no slot answers that repeats a recorded one within a minute (a take of the same kind with its `takenAt` within 60 s, a skip anchored within 60 s) is answered with that row; the check reads what rows record, so a pending slot, a deleted row or a take at another time never counts. Non-skipped intakes auto-decrement pen inventory (best-effort), refresh the per-day compliance rollup, and — for `oneShot:true` medications — flip `active` to false.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      requestBody: {
        required: true,
        content: { "application/json": { schema: intakeSchema } },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "201": {
          description:
            "Intake event created. A dose no slot answers is stored on its own instant (`scheduledFor = takenAt`); when another live row of the medication holds that exact instant (an extra dose logged on the minute of a slot), it is stored on the next free millisecond, both fields moved together.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                recordedIntakeEventResource,
                "CreateMedicationIntakeResponse",
              ),
            },
          },
        },
        "200": {
          description:
            "Idempotent replay — the original event is returned without creating a new row (a key replay with `alreadyTaken: false`, a keyless skip within a minute of a recorded skip the same way). A keyless take that no slot answers, within a minute of a recorded take of the same kind on its own instant (an extra dose of an extra dose, a plain take of a plain take), is a double tap: that row with `alreadyTaken: true`, nothing written. Also a repeat: a take that names no slot, within two hours of a take a dose already holds, returns that row with `alreadyTaken: true` and writes nothing, unless a later open dose is due or at most an hour ahead and nearer: then it is that dose (one further away is a dose of its own and answers the nearest open slot, 201). A take or a skip that names a slot already holding a take answers the same way: the first take is never overwritten from here, and a deliberate change of a recorded take goes through the row (`PUT /api/medications/{id}/intake/{eventId}`, or `POST /api/medications/intake` for a skip).",
          content: {
            "application/json": {
              schema: dataEnvelope(
                recordedIntakeEventResource,
                "ReplayMedicationIntakeResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        ...recordWriteRateLimitResponse,
        "422": {
          description:
            "Body validation failed (multi-issue envelope), or `meta.errorCode` names the refusal: `medications.intake.idempotencyKey.reused` (v1.51.0, the key already names a dose of another medication), `medications.intake.injection_site.disallowed`, `medications.intake.force_slot.invalid`, `medications.intake.force_slot.occupied` (the pinned slot already holds a take the person recorded; since v1.49.0 `meta.slotInstant`, `meta.takenAt` and `meta.takenVia` name the slot and that take, the way an `alreadyTaken` answer does. Since v1.51.0 a skip, a missed dose and an automatically recorded one do not refuse the pin: the take replaces them, and `meta.takenAt` is always set; nor is a pin refused where two plans of the medication are due at that minute, which are one dose: it answers `alreadyTaken`), or (v1.42.0) `medication.intake.notTracked` when the medication is kept as a record only (`trackIntake: false`). Its stored history stays; a new dose is refused rather than stored and counted nowhere. The check runs after ownership, so a foreign medication is still a 404.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
    get: {
      tags: ["Medications"],
      summary: "List a medication's intake events",
      description:
        "Paged intake history for one medication (tombstoned rows excluded). `status` filters by action state: `all` (default, byte-stable pre-v1.4.37 contract), `taken`, `skipped`, or `completed` (taken OR skipped — hides the ambiguous never-confirmed rows). Sorting by `takenAt` pins NULLs last so skipped/planned rows do not float above real timestamps.",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: listIntakeEventsSchema,
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Intake event page.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  events: z.array(medicationIntakeEventResource),
                  meta: z.object({
                    total: z.number().int().nonnegative(),
                    limit: z.number().int().positive(),
                    offset: z.number().int().nonnegative(),
                  }),
                }),
                "ListMedicationIntakeEventsResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/inventory": {
    get: {
      tags: ["Medications"],
      summary: "List a medication's supply containers",
      description:
        "Returns every inventory item (all states) for the medication, ordered by state, then `expiresAt`, then `createdAt`. Items count UNITS; divide by the medication's `unitsPerDose` for dose-level figures. v1.19.0 (iOS#25) — also returns a server-computed `summary` (the canonical {`unitsRemaining`, `unitsTotal`, `dosesRemaining`, `dosesTotal`, `expiredUnits`}); clients render it directly rather than re-deriving the Bestand headline, so web and iOS agree. Since v1.51 `summary` is null for a medication dosed in `applications`: its packs are listed, what is left in them is not known. The same goes while the contents of an unused or open pack are unknown.",
      requestParams: {
        path: z.object({ id: z.string() }),
        header: newerNamesHeader(
          "medication.topical",
          "`unitsTotal` (null) of a medication dosed in `applications`",
        ),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Inventory item list.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  items: z.array(medicationInventoryItemResource),
                  summary: medicationSupplySummaryResource.nullable(),
                  meta: z.object({ total: z.number().int().nonnegative() }),
                }),
                "ListMedicationInventoryResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Register a new supply container",
      description:
        "Creates an ACTIVE inventory item with `unitsRemaining = unitsTotal`. The request's `unitsTotal` field carries UNITS (1–1000); only for a medication dosed in `applications` it may be left out, and the contents stay unknown. Rate-limited 30/min/user. Audits as `medication.inventory.create`.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: createInventoryItemSchema },
        },
      },
      responses: {
        ...idempotentWrite(),
        ...recordRefusal(),
        "201": {
          description: "Created inventory item.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationInventoryItemResource,
                "CreateMedicationInventoryItemResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/inventory/{itemId}": {
    patch: {
      tags: ["Medications"],
      summary: "Mutate a supply container",
      description:
        "Per-item operations: manual first-use (`markAsFirstUseAt`), used-up override (`markAsUsedUp`), printed-expiry correction, absolute remaining-unit correction (`unitsRemaining`, clamped to the item's capacity), notes. The canonical state machine re-derives the state after every mutation. Audits as `medication.inventory.update`.",
      requestParams: {
        path: z.object({ id: z.string(), itemId: z.string() }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: updateInventoryItemSchema },
        },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Updated inventory item.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationInventoryItemResource,
                "UpdateMedicationInventoryItemResponse",
              ),
            },
          },
        },
        "404": {
          description:
            "Inventory item not found (or owned by another user / medication).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Delete a supply container",
      description:
        "Hard-deletes the inventory item. The audit log captures the before-state (`medication.inventory.delete`) so a row can be reconstructed if needed. Consumption stamps on intake events that reference the item stay in place; a later restore skips the missing container.",
      requestParams: {
        path: z.object({ id: z.string(), itemId: z.string() }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Deletion succeeded.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ id: z.string(), deleted: z.boolean() }),
                "DeleteMedicationInventoryItemResponse",
              ),
            },
          },
        },
        "404": {
          description:
            "Inventory item not found (or owned by another user / medication).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/extract": {
    post: {
      tags: ["Medications"],
      summary:
        "Extract scheduling fields from a free-text medication description",
      description:
        "Runs the user's free-text description through the Coach provider chain and returns a citation-guarded partial payload the wizard merges onto whatever the user already typed. `name` and `dose` are dropped when not substring-matched in the original text so the wizard cannot land a hallucinated brand or dose. `cadenceKind` / `doseUnit` / `weekdays` are closed enums; numeric fields are clamped. Answers under the `medicationExtract` capability (the operator's reading-documents switch; free-text medication input is health data, so any provider in the chain that leaves the machine needs an active `ai_extraction` or `ai_full` consent receipt). Rate-limited 10 requests / 5 minutes / user, gated against the daily Coach token budget (429 `coach.budget.exceeded`).",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: medicationExtractRequest },
        },
      },
      responses: {
        "200": {
          description: "Citation-guarded partial extraction.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationExtractionResult,
                "MedicationExtractResponse",
              ),
            },
          },
        },
        "502": {
          description:
            "Upstream provider returned an unparseable or off-schema reply.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "403": {
          description: aiExtractionRefusalDescription("medicationExtract"),
          content: { "application/json": { schema: errorEnvelope } },
        },
        "503": {
          description:
            'No answer could be produced. `meta.errorCode = "ai.provider.none"` (with `meta.capability` and `meta.reason = "no_provider"`): no AI provider is configured for the calling user or the operator — the status predates the capability envelope and is kept for clients that branch on it. `ai.unavailable`: the capability could not be resolved and failed closed. `ai.failure.<code>`: every provider in the chain failed, and `<code>` says why, from the same closed list as `GET /api/ai/job-failures` (`provider_empty`, `provider_reasoning_only`, `provider_timeout`, `provider_unreachable`, `credential_expired`, `rate_limited`, `provider_error`, ...). Treat an unknown code as `provider_error`.',
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/cadence": {
    get: {
      tags: ["Medications"],
      summary: "Cadence + compliance read for a medication",
      deprecated: true,
      description:
        "Deprecated in v1.51, removed in v1.52: no client reads it. The dose history (`/dose-history`) carries the timeline and `/compliance` the figures. Returns the expected-vs-actual dose timeline for the requested window plus the four compliance chip values that drive the detail-page section. Pure computation — no writes. Day boundaries are resolved in the user's IANA timezone so a Tokyo user and a Berlin user see the same chips for the same medication. The `days` query parameter caps at 180.",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: z.object({
          days: z.coerce
            .number()
            .int()
            .min(1)
            .max(180)
            .optional()
            .describe("Window size in days (default 30, max 180)."),
        }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Cadence response.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationCadenceResponse,
                "GetMedicationCadenceResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/compliance": {
    get: {
      tags: ["Medications"],
      summary: "Batched adherence read for every medication of the caller",
      description:
        "Returns one compact row per non-PRN medication. A scheduled medication with no local schedule remains in the array with applicable=false and reason NO_LOCAL_SCHEDULE. compliance7/compliance30 stay non-null as all-zero compatibility placeholders for released clients; aware clients must ignore those percentages when applicable=false. complianceDisplay is null.\n\n" +
        "v1.42.0, additive: `meta.aggregate` carries one figure for the whole account (`MedicationComplianceAggregate`, weighted by expected doses across the applicable medications; `null` when none applies), so a client never averages the rows itself. `days` (30, 60, 90, 180 or 365) adds a `complianceN` block in the same shape to every row and to the aggregate, for a report that covers its own window; `meta.days` echoes it. Any other `days` is a 422 rather than a rounded window.",
      requestParams: {
        query: z.object({
          days: z
            .enum(["30", "60", "90", "180", "365"])
            .optional()
            .describe(
              "Report window in days. 30 is already `compliance30`; the others add `compliance60` / `compliance90` / `compliance180` / `compliance365`.",
            ),
        }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description:
            "One adherence row per medication, and the account aggregate in `meta`.",
          content: {
            "application/json": {
              schema: z
                .object({
                  data: z.array(medicationComplianceSummaryEntry),
                  error: z.null(),
                  meta: z
                    .object({
                      aggregate: medicationComplianceAggregate.nullable(),
                      days: z
                        .union([
                          z.literal(30),
                          z.literal(60),
                          z.literal(90),
                          z.literal(180),
                          z.literal(365),
                        ])
                        .optional()
                        .describe("The `days` the request asked for."),
                      requestId: z.string().optional(),
                    })
                    .describe(
                      "Absent on servers older than v1.42.0; a client that reads it treats absence as no aggregate.",
                    ),
                })
                .meta({ id: "ListMedicationComplianceResponse" }),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/compliance": {
    get: {
      tags: ["Medications"],
      summary: "Adherence read for a medication",
      description:
        "Returns the cadence-aware adherence payload. A scheduled medication with no local schedule returns applicable=false, reason NO_LOCAL_SCHEDULE, non-null all-zero compliance7/compliance30 compatibility placeholders, a null display block, and an empty daily grid. Aware clients must not render the placeholder percentages. Medications with a local schedule preserve the existing arithmetic, including windows in which no dose is due.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      responses: {
        "200": {
          description: "Compliance response.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationComplianceResponse,
                "GetMedicationComplianceResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/efficacy": {
    get: {
      tags: ["Medications"],
      summary: 'Efficacy view for a medication ("Wirkung")',
      description:
        "Returns the resolved, strictly-descriptive efficacy DTO: the outcome metric(s)/lab(s) the medication's class targets, the target series with start/dose-change/pause markers, a before/after-start comparison, the cadence-aware adherence lane, an optional conservative level-shift note, the data-floor state, and the retarget options. Association-only — there is no verdict / score field. `eligible:false` (with `reason`) marks a one-shot or no-target medication whose tab is hidden.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      responses: {
        "200": {
          description: "Efficacy view.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationEfficacyResponse,
                "GetMedicationEfficacyResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/efficacy/target": {
    put: {
      tags: ["Medications"],
      summary: "Set or clear the efficacy-target override",
      description:
        "Persists the user's explicit efficacy target for a medication (the only thing the view stores; everything else is derived each read). Pin exactly one of `measurementType` / `biomarkerId`, or pass `clear:true` to revert to the derived target. The record's owner, or the guardian of a managed profile (#1408); an adult's delegate is refused with 403 at every level.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: setMedicationEfficacyTargetRequest },
        },
      },
      responses: {
        "200": {
          description: "Override set or cleared.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  ok: z.boolean().optional(),
                  cleared: z.boolean().optional(),
                }),
                "SetMedicationEfficacyTargetResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication or biomarker not found.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/dose-history": {
    get: {
      tags: ["Medications"],
      summary: "Per-slot dose-history ledger (Verlauf tab)",
      description:
        "Returns the full per-slot ledger for the medication over [from, to]: every expected slot with a status (taken on-time / taken late / skipped / missed / upcoming) plus every off-schedule intake tagged ad-hoc. Built from the SAME band minter + `reconstructDoseHistory` the compliance % consumes, so the history view and the rate can never disagree. v1.32.8 (iOS #64) surfaces `intake.source` so a client can label how each dose was recorded. Ownership-scoped to the record the request resolves (a delegate whose grant opens the medications reads the owner's ledger); rate-limited 60/min per caller; reads only non-deleted rows. Auth via cookie or Bearer.",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: doseHistoryQuery,
      },
      responses: {
        "200": {
          description: "Dose-history ledger.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                doseHistoryResponse,
                "GetDoseHistoryResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
  "/api/medications/resolved-slots": {
    get: {
      tags: ["Medications"],
      summary: "Resolved slots of every medication over a window",
      description:
        "Since v1.49.0. Every scheduled dose of the record's medications that can be due (active, not as-needed, intake tracked) with its slot time in [from, to], each with its resolved state. One request for what a client otherwise reads per medication from `GET /api/medications/{id}/dose-history`: the slots and states come from the same dose ledger and resolver as the dose history, the today list and the medication card, over the same window, so they never disagree. The statement count does not grow with the number of medications. The window is at most 14 days; without `from` and `to` it runs from two days back to eight days ahead. Auth, scope and rate limit as `dose-history`: a read of the `medications` section of the record the request resolves (cookie, or a Bearer token that reads medications), 60 requests a minute per caller, no server cache.",
      requestParams: { query: resolvedSlotsQuery },
      responses: {
        "200": {
          description: "Resolved slots per medication.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                resolvedSlotsResponse,
                "GetResolvedMedicationSlotsResponse",
              ),
            },
          },
        },
        ...recordRefusal(),
        ...stdResponses,
        "422": {
          description:
            "Query validation failed: an instant that is not ISO 8601, `to` before `from`, or a window over 14 days.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/medications/{id}/intake/backfill": {
    get: {
      tags: ["Medications"],
      summary: "Preview the open doses of a range of days",
      description:
        "Since v1.50.0. The scheduled doses of the medication in the local days `from` to `to` (inclusive, in the record owner's zone) that are neither taken nor skipped and whose time has come, and the stock recording them would use. The server resolves the doses from the dose ledger the history and the compliance rate read; a client names days, never doses. The range ends by today and spans at most 90 days. The owner, or the guardian of a managed profile (an adult's delegate is refused), 30 requests a minute per caller.",
      requestParams: {
        path: z.object({ id: z.string() }),
        query: medicationBackfillRangeSchema,
      },
      responses: {
        "200": {
          description: "The open doses of the range.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationBackfillPreviewResponse,
                "GetMedicationBackfillPreviewResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "A day that is not `YYYY-MM-DD`, `to` before `from` (`backfill.range.order`), a range ending after today (`backfill.range.future`) or longer than 90 days (`backfill.range.too_long`), or a medication whose intake is not tracked.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Medications"],
      summary: "Log the open doses of a range of days as taken",
      description:
        "Since v1.50.0. Records every dose the preview of the same range lists as taken at its scheduled time, through the same slot write as a single take: stock is used once per dose, and a dose already taken or skipped is not touched, so a repeated request records nothing twice. Past doses send no reminder and no per-dose confirmation push; the other devices get one silent intake sync. One audit row per request (`medication.intake.backfill`). Idempotent via the `Idempotency-Key` header as well.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: medicationBackfillRangeSchema },
        },
      },
      responses: {
        ...idempotentWrite(),
        "200": {
          description: "What the request recorded.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationBackfillResult,
                "PostMedicationBackfillResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Body validation failed, or the range is refused as in the preview.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/medications/{id}/schedule-revisions": {
    get: {
      tags: ["Medications"],
      summary: "List a medication's archived schedule eras",
      description:
        "Returns every archived schedule era (newest first) plus `currentSince`, the instant the live plan took over. The dose-history ledger and compliance tallies already mint past days against these eras; this read powers the Zeitplan-tab history timeline.",
      requestParams: {
        path: z.object({ id: z.string() }),
        header: newerNamesHeader(
          "medication.topical",
          "the dose unit `applications` (worded in the response language)",
        ),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Era list.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                scheduleRevisionListResponse,
                "ListScheduleRevisionsResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    post: {
      tags: ["Medications"],
      summary: "Append a manual schedule era (pre-tracking history)",
      description:
        "Records that the medication dosed at the given daily times during `[validFrom, validUntil)` — history from before the schedule was edited in the app. The era must end at or before the start of the live plan and must not overlap an existing era; violations return 422. The snapshot is shaped exactly like a write-path archive (`FREQ=DAILY`, window pulled to the min/max of the times), so every historical surface reads it transparently. Audits as `medication.schedule_revision.created`.",
      requestParams: {
        path: z.object({ id: z.string() }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: scheduleRevisionCreateSchema },
        },
      },
      responses: {
        ...recordRefusal(),
        "201": {
          description: "Manual era created.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                scheduleRevisionResource,
                "CreateScheduleRevisionResponse",
              ),
            },
          },
        },
        "404": {
          description: "Medication not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/{id}/schedule-revisions/{revisionId}": {
    patch: {
      tags: ["Medications"],
      summary: "Correct a recorded schedule era",
      description:
        "Corrects an era's bounds and, when sent, its dose times. The era keeps its rhythm, dose and label. New times are refused with 422 and `meta.errorCode: medications.scheduleRevision.timesNotEditable` on an era of several entries or an as-needed one, and more than one time on a rolling or one-time plan; leave `timesOfDay` out to correct the period alone. A `MANUAL` era updates in place; an `ARCHIVED` era stays as the immutable audit record and the correction is minted as a superseding `MANUAL` revision that takes its place in every historical surface (the response carries the correction's id). Validation mirrors the sibling POST: the era must end at or before the start of the live plan and must not overlap another active era; violations return 422. An era that has already been corrected refuses with 409. Audits as `medication.schedule_revision.updated`.",
      requestParams: {
        path: z.object({ id: z.string(), revisionId: z.string() }),
      },
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: scheduleRevisionUpdateSchema },
        },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Era corrected.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                scheduleRevisionResource,
                "UpdateScheduleRevisionResponse",
              ),
            },
          },
        },
        "404": {
          description:
            "Medication or revision not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The revision has already been superseded by a correction.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Medications"],
      summary: "Delete a manually added schedule era",
      description:
        "Removes a `MANUAL` era — one appended through the sibling POST, or a correction minted by PATCH (deleting a correction restores the archived original it superseded). Write-path archives (`source: ARCHIVED`) are immutable history and refuse with 409. Audits as `medication.schedule_revision.deleted`.",
      requestParams: {
        path: z.object({ id: z.string(), revisionId: z.string() }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Deletion succeeded.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.boolean() }),
                "DeleteScheduleRevisionResponse",
              ),
            },
          },
        },
        "404": {
          description:
            "Medication or revision not found (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The revision is a write-path archive (`ARCHIVED`) and cannot be deleted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/intake/dose-history-import": {
    post: {
      tags: ["Medications"],
      summary: "Import a dose history exported from another medication tracker",
      description:
        "Reads a ten-column CSV export covering a whole regimen (multiple medications in one file), matching each row against the caller's existing medications by name — a medication is NEVER created from an import file. `text/csv` carries the actual dose history (`Date`/`Scheduled Date` in separate columns, mapped onto `takenAt`/`scheduledFor`). `application/json` is accepted at the content-type check but the documented JSON export shape always refuses at 422 (`json_carries_no_intake_time`): it has no field for when a dose was actually taken, and inferring one from the scheduled time would manufacture an on-time history the file never claimed. Body capped at 16 MB and 30 000 importable rows. `?dryRun=1` parses, matches, and returns the file verdict WITHOUT writing. Since v1.51.0 an import sent with a session brings back the doses it holds that were deleted before it was submitted. One sent with a Bearer token leaves every deleted dose deleted and counts it as `already_recorded`. A real submission queues the write onto the same background job the per-medication import uses (chunked, heartbeated, resumable) and returns 202 with a `statusUrl` to poll. Shares the `import:` rate bucket with every other bulk import surface, " +
        IMPORT_RATE_LIMIT_DOC +
        ". Auth via cookie or Bearer.",
      parameters: [
        {
          name: "dryRun",
          in: "query",
          required: false,
          schema: { type: "string", enum: ["1", "true"] },
          description:
            "When `1` / `true`, parse + match + return the file verdict without queuing a write.",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "text/csv": { schema: { type: "string" } },
          "application/json": { schema: { type: "string" } },
        },
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Dry-run verdict (nothing written).",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationDoseHistoryImportResponse,
                "MedicationDoseHistoryImportDryRunEnvelope",
              ),
            },
          },
        },
        "202": {
          description: "Import queued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                medicationDoseHistoryImportResponse,
                "MedicationDoseHistoryImportQueuedEnvelope",
              ),
            },
          },
        },
        "409": {
          description: "A dose-history import is already in progress.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "File exceeds the 16 MB limit.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "Content-Type must be text/csv or application/json.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "503": {
          description: "Background worker is not available.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The file could not be read (see `MedicationDoseHistoryImportFatalReason` for the closed `errorCode` set), or it holds more than 30 000 importable rows (`errorCode: too_many_rows`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "400": {
          description:
            "The request body could not be read. Nothing was imported.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/medications/{id}/intake/import/{jobId}/status": {
    get: {
      tags: ["Medications"],
      summary: "Poll a per-medication intake-import job",
      description:
        "Returns the queued/running/finished state of a per-medication intake-import job, scoped to the caller's own medication. A job created by the account-wide dose-history import (which carries no `medicationId`) never resolves through this path — poll its own `statusUrl` instead. v1.33.0 widened `result.skipReasons[].reason` / `progress.skipDetails[].reason` to the full 16-value `MedicationImportSkipReason` set. A foreign or unknown job/medication id is sealed as 404. Auth via cookie or Bearer.",
      requestParams: {
        path: z.object({ id: z.string(), jobId: z.string() }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Current job status.",
          content: {
            "application/json": {
              schema: medicationIntakeImportJobStatusEnvelope,
            },
          },
        },
        "404": {
          description:
            "No such job for this medication (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/medications/intake/dose-history-import/{jobId}/status": {
    get: {
      tags: ["Medications"],
      summary: "Poll an account-wide dose-history-import job",
      description:
        "Returns the queued/running/finished state of a dose-history-import job created by `POST /api/medications/intake/dose-history-import` — the `statusUrl` that create response carries. Identical response projection to the per-medication `/api/medications/{id}/intake/import/{jobId}/status` (both read through the same `readMedicationIntakeImportJob` helper); this path narrows to the account-wide job (`medicationId: null`), so a per-medication job id 404s here and vice versa. A foreign or unknown job id is sealed as 404. Auth via cookie or Bearer.",
      requestParams: {
        path: z.object({ jobId: z.string() }),
      },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "Current job status.",
          content: {
            "application/json": {
              schema: medicationIntakeImportJobStatusEnvelope,
            },
          },
        },
        "404": {
          description:
            "No such job for this account (or owned by another user).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
};
