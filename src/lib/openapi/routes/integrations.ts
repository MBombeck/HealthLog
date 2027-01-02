/**
 * OpenAPI route table — third-party integrations.
 *
 * Three families live here:
 *
 *   * the HealthKit config the iOS client drives,
 *   * the per-provider surfaces under `/api/<provider>/*` — credentials,
 *     status, disconnect, sync and the token probe, for Google Health,
 *     Nightscout, Oura, Polar, Strava, WHOOP and Withings,
 *   * the cross-provider surfaces under `/api/integrations/*` — the
 *     consolidated status envelope, the park-resume endpoints and the
 *     connection probes for the four providers that have one there.
 *
 * The same verb name does NOT mean the same contract across providers, and the
 * descriptions say so per path rather than smoothing it over. Three divergences
 * are worth knowing before reading further:
 *
 *   * `POST /api/<provider>/disconnect` is 404-on-repeat for all seven
 *     providers that have one; `DELETE /api/<provider>/credentials` is an
 *     idempotent 200 for all six. The same user-facing gesture, opposite
 *     contracts, and the split follows the URL rather than the provider.
 *   * `/api/<provider>/test` answers `{ ok, latencyMs }`; the same-named
 *     `/api/integrations/<provider>/test` answers `{ ok, lastSyncedAt,
 *     latencyMs }`, and the Google Health one additionally accepts a body that
 *     changes the response shape entirely.
 *   * `GET /api/withings/status` refreshes and re-persists the OAuth token as a
 *     side effect. No other status read writes anything.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`.
 * Response DTOs are declared here mirroring the route handlers; request schemas
 * come from `src/lib/validations/*` so the wire contract stays single-source.
 */
import { z } from "zod/v4";
import { GARMIN_BACKFILL_STEPS } from "@/lib/garmin/backfill-progress";
import {
  CONNECTION_HEALTH_ACTIONS,
  CONNECTION_HEALTH_REASONS,
  CONNECTION_HEALTH_STATES,
  RECENT_CALL_STATUSES,
} from "@/lib/integrations/connection-health";
import type { ZodOpenApiObject } from "zod-openapi";
import {
  OVERVIEW_CHANNEL_KEYS,
  OVERVIEW_REASONS,
  OVERVIEW_SETUP_NOTES,
  OVERVIEW_SOURCE_KEYS,
  OVERVIEW_STATUSES,
} from "@/lib/integrations/overview";
import { googleHealthCredentialsSchema } from "@/lib/validations/google-health";
import { WITHINGS_PLAN_FEATURES } from "@/lib/withings/plan-features";
import { OURA_SCOPE_GATED_COLLECTIONS } from "@/lib/oura/scope";
import { ouraCredentialsSchema } from "@/lib/validations/oura";
import { polarCredentialsSchema } from "@/lib/validations/polar";
import { stravaCredentialsSchema } from "@/lib/validations/strava";
import { whoopCredentialsSchema } from "@/lib/validations/whoop";
import { nightscoutConnectSchema } from "@/lib/validations/nightscout";
import { sparkyfitnessConnectSchema } from "@/lib/validations/sparkyfitness";
import {
  garminConnectSchema,
  garminKeyExpirySchema,
} from "@/lib/validations/garmin";
import { withingsCredentialsSchema } from "@/lib/validations/withings";
import {
  dataEnvelope,
  errorEnvelope,
  measurementTypeEnum,
  moduleDisabledResponse,
  stdResponses,
} from "./shared";
import { MAX_SYNC_EXCLUSIONS } from "@/lib/sync-exclusions/filter";
import { SYNC_EXCLUSION_SOURCES } from "@/lib/sync-exclusions/service";
import { isoDateTime } from "@/lib/validations/datetime";

// Mirror the route's `directionEnum` — per-metric sync direction.
const healthKitDirectionEnum = z
  .enum(["bidirectional", "readOnly", "writeOnly", "disabled"])
  .describe("Per-metric sync direction.");

// Mirror the batch route's `syncTriggerEnum` — what woke the client for a sync.
const healthKitSyncTriggerEnum = z
  .enum(["foreground", "background", "push", "manual"])
  .describe("What triggered a HealthKit batch.");

// Resolved entry (defaults merged): `kind` + `enabled` are always present.
const healthKitEntry = z
  .object({
    id: z.string().describe("Stable metric key (e.g. `bodyMass`)."),
    kind: z.string().describe("HealthKit sample kind (e.g. `bloodPressure`)."),
    direction: healthKitDirectionEnum,
    enabled: z.boolean(),
  })
  .meta({
    id: "HealthKitEntry",
    description:
      "One resolved HealthKit metric mapping (defaults merged with the user's stored overrides).",
  });

// The health-shaped fields that predate `health`. They are marked deprecated
// in the document and stay on the wire: native builds from before `health`
// still decode them, the current one falls back to them only against a server
// that sends no `health`, and the web card's copied diagnostics read the
// failure streak. No removal release is set.
const LEGACY_HEALTH_FIELD = "Deprecated, still served: read `health`.";

function legacy(text?: string): { deprecated: true; description: string } {
  return {
    deprecated: true,
    description: text ? `${LEGACY_HEALTH_FIELD} ${text}` : LEGACY_HEALTH_FIELD,
  };
}

// Mirrors `src/lib/integrations/sync-verdict.ts` — the server-resolved liveness
// verdict. Apple Health is push-based, so only the data-age arms apply.
const syncHealth = z
  .object({
    verdict: z
      .enum([
        "fresh",
        "stale",
        "stalled",
        "failing",
        "reauth_required",
        "parked",
        "pending_first_sync",
        "disconnected",
      ])
      .describe(
        "Liveness verdict. For Apple Health: `fresh` when data arrived within the last 7 days, `stale` when it did not, `pending_first_sync` when none ever arrived.",
      ),
    since: isoDateTime()
      .nullable()
      .describe("The instant that triggered the verdict; null when none did."),
  })
  .meta({
    id: "SyncHealth",
    description:
      "Server-resolved sync-health verdict. The single source of liveness truth — `lastSyncedAt` alone cannot express 'this pipe stopped delivering'.",
  });

// Mirrors `ConnectionHealth` in `src/lib/integrations/connection-health.ts`:
// the one server-resolved state per connection every client renders.
export const connectionHealth = z
  .object({
    state: z
      .enum(CONNECTION_HEALTH_STATES)
      .describe(
        "`ok` data is arriving (or the first sync is still due). `limited` it works, but the types in `unavailable` cannot be delivered (provider plan or missing permission). `degraded` temporary provider trouble or unexpected silence; the server keeps retrying, `since` dates it. `action_required` the user has to do the one thing in `action`.",
      ),
    reason: z
      .enum(CONNECTION_HEALTH_REASONS)
      .describe(
        "Why the state is what it is. ok: `data_arriving`, `first_sync_pending`. limited: `plan_limited`, `permission_limited`. degraded: `provider_errors`, `sync_stalled`, `no_new_data`, `unexpected_silence` (the integration watchdog saw a source that normally delivers daily go quiet). action_required: `reauth_required`, `paused_after_errors`. Pick the sentence from this code alone.",
      ),
    since: isoDateTime()
      .nullable()
      .describe(
        "When the current degraded / action_required condition started. Null for ok and limited.",
      ),
    action: z
      .enum(CONNECTION_HEALTH_ACTIONS)
      .nullable()
      .describe(
        "The one action that resolves the state: `reconnect` (run the provider's connect flow again) or `resume` (POST the provider's resume route). Also `reconnect` on a `limited` connection whose gap is a missing permission. Null when nothing the user can do helps.",
      ),
    unavailable: z
      .array(
        z.object({
          item: z
            .string()
            .describe(
              "Provider data-type key, e.g. `spo2`, `vo2Max`, `activity`.",
            ),
          cause: z.enum(["plan", "permission"]),
        }),
      )
      .describe(
        "Data types this connection cannot deliver. Present in every state, empty when nothing is withheld.",
      ),
    lastSuccessAt: isoDateTime()
      .nullable()
      .describe(
        "Last successful sync. For Apple Health, the last accepted batch.",
      ),
    lastDataAt: isoDateTime()
      .nullable()
      .describe(
        "Newest data this source delivered: for polled providers when the newest reading or workout was taken, for Apple Health when a sync last brought a new sample. Null when nothing has arrived.",
      ),
    diagnostics: z
      .object({
        ledgerState: z
          .string()
          .nullable()
          .describe("The stored sync-ledger state. Null for Apple Health."),
        failingLegs: z.array(z.string()),
        failingSince: isoDateTime().nullable(),
        lastAttemptAt: isoDateTime().nullable(),
        verdict: z
          .string()
          .describe("The `SyncHealth` verdict the state was derived from."),
        recentCalls: z
          .array(
            z.object({
              endpoint: z
                .string()
                .describe(
                  "Sync leg name (`sleep`, `measures`, `sync`, `token_refresh`), or `batch:<TYPE>` for Apple Health. Never a URL.",
                ),
              status: z.enum(RECENT_CALL_STATUSES),
              at: isoDateTime(),
              errorCode: z
                .string()
                .nullable()
                .describe(
                  "Short error code (`401`, `invalid_grant`, `scope_missing`); anything not shaped like one is dropped.",
                ),
            }),
          )
          .max(10)
          .describe("The last ten sync attempts, newest first."),
      })
      .describe(
        "Redacted diagnostics for a bug report. Carries no token, no error message, no health value and no account identifier, so a client may offer it for copying as is.",
      ),
  })
  .meta({
    id: "ConnectionHealth",
    description:
      "The one server-resolved health state of a connection (v1.42.4). It folds the ledger state, the liveness verdict, plan and permission gaps, provider reauth flags and the integration watchdog's silence flag into four states. Clients render it and never recompute it. The older health-shaped fields beside it stay for one release after the clients read `health`, then go.",
  });

// #1220 — a Google Health backfill that ended a data type's history short of
// its beginning says where and why, so a client can say so instead of
// "older history is still loading".
const googleHealthBackfillEnded = z
  .array(
    z.object({
      type: z
        .string()
        .describe(
          "The measurement type whose imported history ends here (e.g. `PULSE` for heart rate).",
        ),
      endsAt: isoDateTime().describe(
        "The oldest instant the imported history of this type reaches back to.",
      ),
      reason: z
        .enum(["horizon", "no_progress"])
        .describe(
          "`horizon`: the backfill reads back a set number of years (`GOOGLE_HEALTH_BACKFILL_HORIZON_YEARS`, twenty by default) and the history goes further. `no_progress`: Google kept returning pages that reached no further back, so the import stopped there.",
        ),
    }),
  )
  .describe(
    "Data types whose history backfill ended before the beginning of their history, with where and why. Empty when every type was read to its start. Kept after the backfill completes; cleared on reconnect.",
  );

const metricFreshnessEntry = z
  .object({
    type: z
      .string()
      .describe(
        "The measurement type (e.g. `RESPIRATORY_RATE`), `WORKOUTS` for the workout leg, `CYCLE_DAYS` for the period days a wearable imported (Garmin, Oura), or (Apple Health only, since v1.42.4) `MEDICATION_DOSE` for medication doses imported from Apple Health. Clients should show or skip a type they do not know rather than fail.",
      ),
    lastSeenAt: isoDateTime().describe(
      "Newest recorded reading for this type from this source. On `CYCLE_DAYS`, the newest cycle day at noon UTC.",
    ),
    count: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "How many live cycle days the source holds. Present on `CYCLE_DAYS` only.",
      ),
    stale: z
      .boolean()
      .describe(
        "This type has gone quiet while the source around it reads healthy — the dead-pipe signature (e.g. a single revoked HealthKit permission). Only ever true when the verdict is `fresh`.",
      ),
  })
  .meta({
    id: "MetricFreshnessEntry",
    description:
      "Per-metric-type last-seen timestamp with the server-computed staleness flag. Only types that have actually delivered appear — absence is absence, never an invented row.",
  });

// #1173 — the Apple Health read adds when each type last ARRIVED, under which
// trigger, and when a sync last brought something new for it. Mirrors
// `HealthKitFreshnessEntry` in `src/lib/integrations/healthkit-type-sync.ts`.
const appleHealthMetricFreshnessEntry = metricFreshnessEntry
  .extend({
    oldestSeenAt: isoDateTime()
      .optional()
      .describe(
        "Since v1.49.0: the oldest stored reading of this type from Apple Health, in the same scope as `lastSeenAt` (live rows only; the oldest `takenAt`, or slot of a skipped dose, on `MEDICATION_DOSE`; the oldest start on `WORKOUTS`). Below it the server holds nothing of the type from Apple Health, so a history walk that has met only duplicates can jump here and go on below. Unlike `lastSeenAt` on a type the app writes back, it never counts a reading entered here. Absent on a server before v1.49.0.",
      ),
    lastReceivedAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "When a live sync batch last brought a new or changed row of this type. Since v1.45 a batch that carried the type with duplicates only (an unchanged `stats:` re-post or an hour posted again with its stored value included) does not move it, nor `lastTrigger` or `lastBackgroundAt`; it moves `lastSeenDuplicateAt`. Before v1.45 duplicates counted too, so a stored value can still date from a duplicates-only batch. Null when no live sync has brought anything for it yet: a type that so far came only from the export import, or from before v1.42. `lastSeenAt` is when the newest sample was TAKEN; this is when the server last RECEIVED the type. Omitted on the `WORKOUTS` entry, which the ledger does not cover, and on every entry when the ledger read failed.",
      ),
    lastTrigger: healthKitSyncTriggerEnum
      .nullable()
      .optional()
      .describe(
        "The `syncTrigger` of that batch. Null when the client reported none. A type whose trigger is only ever `manual` reaches the server only through a user-started full sync. Same omission rules as `lastReceivedAt`.",
      ),
    lastNewSampleAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "When a live sync batch last brought a new or updated sample of this type, as opposed to duplicates only. Since v1.45 this moves together with `lastReceivedAt`; the two differ only on a row last written before. Null when none has. Same omission rules as `lastReceivedAt`.",
      ),
    lastBackgroundAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        'When a batch with `syncTrigger: "background"` last carried this type (since v1.42.4). A later `foreground`, `push` or `manual` batch moves `lastReceivedAt` and `lastTrigger` but leaves this standing, so opening the app does not hide an earlier background arrival. Null when the type has never arrived in the background as far as the server recorded: before v1.42.4 only the latest arrival was kept, so a type whose latest arrival then was a background one starts with that date and every other type starts null. Same omission rules as `lastReceivedAt`.',
      ),
    lastSeenDuplicateAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "v1.45 — when a live sync batch last carried this type with duplicates only, nothing new or changed. Later than `lastReceivedAt` means the phone keeps sending the type but nothing new has arrived since `lastReceivedAt`. Null when no duplicates-only batch was recorded for an existing ledger row since v1.45. Same omission rules as `lastReceivedAt`; absent on older servers.",
      ),
    lastBackfillAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        'v1.43 — when a batch with `syncTrigger: "backfill"` last carried this type. A backfill moves only this and `syncProgress`, never `lastReceivedAt`, `lastTrigger`, `lastBackgroundAt` or the account-level sync stamps, so catching up history does not read as a run of healthy daily syncs. Absent on older servers.',
      ),
    lastEnteredHereAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "v1.43.7 — present only on a type the app writes back to Apple Health (weight, blood pressure, blood glucose while their entry is `bidirectional` or `writeOnly` and enabled): when the newest reading of the type was entered here rather than arriving from Apple Health, or null when none was. Such readings go to the phone and never come back as an arrival, so `stale` already counts them: the type is quiet only when both are. Since v1.43.9 `lastSeenAt` on such a type is the newer of this and the newest reading from Apple Health, because a reading entered here is in Apple Health too; show both as the server sends them and do not recompute `stale`.",
      ),
  })
  .meta({
    id: "AppleHealthMetricFreshnessEntry",
    description:
      'Per-type Apple Health freshness: the newest sample\'s timestamp and staleness flag, plus the per-type arrival facts recorded by `POST /api/measurements/batch` (v1.42). Since v1.42.4 the list can also hold a `MEDICATION_DOSE` entry: `lastSeenAt` is the newest live dose imported from Apple Health (its `takenAt`, or its slot for a skipped dose), and the arrival facts come from `POST /api/medications/intake/bulk` entries sent with `source: "APPLE_HEALTH"`. A dose recorded in the app does not move them. Doses are never flagged `stale`.',
  });

// Issue #778 — the two backfill-progress figures the server genuinely holds.
// The iOS app drives the backfill; its queue, throttle state, and any ETA
// live on the device and are deliberately absent here.
const appleHealthSyncProgress = z
  .object({
    recordsAccepted: z
      .number()
      .int()
      .describe(
        "Measurement + workout rows carrying the `APPLE_HEALTH` source (live batch ingest and the one-shot export import both write it). Soft-deleted measurement rows are excluded.",
      ),
    oldestMeasuredAt: isoDateTime()
      .nullable()
      .describe(
        "Earliest instant reached across those rows (`measuredAt` for measurements, `startedAt` for workouts); null when nothing has arrived. During a first-run backfill this walks backwards as history lands.",
      ),
  })
  .meta({
    id: "AppleHealthSyncProgress",
    description:
      "Server-side Apple Health backfill progress: how many rows have been accepted and how far back in time they reach. Only what the server actually knows — no ETA, no device-side queue state.",
  });

const healthKitConfigResponse = z
  .object({
    entries: z.array(healthKitEntry),
    lastSyncedAt: isoDateTime()
      .nullable()
      .describe(
        "When HealthKit last synced for this user; null when never (and always null on the PATCH echo).",
      ),
    lastSyncTrigger: healthKitSyncTriggerEnum
      .nullable()
      .optional()
      .describe(
        "What the client declared triggered the most recent accepted batch. Null when the client sent no trigger — an older build, or a batch that predates the field. Present on the GET read; omitted from the PATCH echo.",
      ),
    lastBackgroundSyncAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "When a batch last arrived without the app being opened (a `background` or `push` trigger). Null when that has never happened. `lastSyncedAt` alone cannot separate a phone that delivers on its own from one that only delivers while the app is open; this field is what does. Present on the GET read; omitted from the PATCH echo.",
      ),
    syncHealth: syncHealth
      .optional()
      .meta(legacy("Present on the GET read; omitted from the PATCH echo.")),
    metricFreshness: z
      .array(appleHealthMetricFreshnessEntry)
      .optional()
      .describe(
        "Per-metric-type freshness for the `APPLE_HEALTH` source, with the per-type arrival facts. Present on the GET read; omitted from the PATCH echo.",
      ),
    syncProgress: appleHealthSyncProgress
      .nullable()
      .optional()
      .describe(
        "Backfill/sync progress summary. Present on the GET read (null when the progress read failed); omitted from the PATCH echo.",
      ),
    health: connectionHealth
      .nullable()
      .optional()
      .describe(
        "The unified Apple Health connection state. Null when the phone has never delivered anything (or the read failed). Present on the GET read; omitted from the PATCH echo.",
      ),
    quietDevices: z
      .array(
        z.object({
          model: z
            .string()
            .nullable()
            .describe("The model the device registered with, or null."),
          quietSince: z
            .string()
            .describe(
              "ISO instant of the device's last Apple Health delivery of a background type.",
            ),
        }),
      )
      .optional()
      .describe(
        "The account's iOS devices whose Apple Health upload has gone quiet against their own rhythm (the stall rule behind the `SYNC_STALLED` notification): only a device that delivers on most days qualifies, and it counts as quiet after 24 hours or twice its usual gap, whichever is longer. Empty when every device delivers. Present on the GET read; omitted from the PATCH echo.",
      ),
    acceptedTypes: z
      .array(z.string())
      .optional()
      .describe(
        "The HealthKit quantity and category identifiers `POST /api/measurements/batch` maps today (e.g. `HKQuantityTypeIdentifierBodyMass`, `HKCategoryTypeIdentifierSleepAnalysis`), sorted. Derived from the server's mapping table, so a type the server defers is never listed. A client requests and sends only types in this list and its own table; when the field is absent (an older server) it keeps its own table. Present on the GET read; omitted from the PATCH echo.",
      ),
  })
  .meta({
    id: "HealthKitConfigResponse",
    description:
      "The resolved HealthKit integration config: the default metric set merged with the user's stored per-metric overrides, plus the sync-health verdict and per-metric freshness.",
  });

// Mirror the route's `patchSchema` — merge-by-id; unknown ids are ignored.
const healthKitPatchEntry = z.object({
  id: z.string().min(1).max(64),
  kind: z.string().min(1).max(64).optional(),
  direction: healthKitDirectionEnum,
  enabled: z.boolean().optional(),
});

const healthKitPatchRequest = z
  .object({
    entries: z.array(healthKitPatchEntry).max(50),
  })
  .meta({
    id: "HealthKitConfigPatchRequest",
    description:
      "Merge-by-`id` update of the HealthKit metric config. Unknown ids are silently ignored; omitted fields fall back to the stored (or default) value for that entry. Up to 50 entries per call.",
  });

// v1.32.28 — on-demand provider sync trigger. Identical response shape
// across Oura / Polar / Strava / Nightscout (`resolveSyncOutcome`), so a
// client renders one outcome card for all four. `outcome` is the
// server-resolved tone, never derived from the HTTP status alone: 200 is the
// transport succeeding, not the write — a run where every row was refused
// still answers 200 with `outcome: "failed"`.
const providerSyncOutcome = z
  .object({
    imported: z
      .number()
      .int()
      .describe("Rows that reached the database this run."),
    failed: z
      .boolean()
      .describe(
        "True when any part of the run did not land — a row, a collection, a leg.",
      ),
    outcome: z
      .enum(["empty", "failed", "partial", "success"])
      .describe(
        "`empty` — nothing new, nothing refused. `failed` — nothing written, something refused. `partial` — some written, some refused. `success` — everything written.",
      ),
  })
  .meta({
    id: "ProviderSyncOutcome",
    description:
      "The result of an on-demand provider sync trigger. No request body; the sync window is derived server-side from the newest row already held, never a client-supplied lookback.",
  });

// v1.32.x — Google Health background sync progress. Mirrors
// `GoogleHealthResourceOutcome` / the route's `resource()` sanitiser
// (`src/app/api/google-health/sync/status/route.ts`): every field is
// re-clamped/re-checked against a closed enum on read, so this documents
// the SANITISED wire shape, not the raw stored blob.
const googleHealthResourceOutcome = z
  .object({
    resource: z
      .string()
      .describe(
        "Resource collection name, lower-cased and slug-sanitised (`[^a-z0-9-]` stripped), capped at 48 chars. `unknown` when the stored value was not a string.",
      ),
    pages: z.number().int().min(0),
    fetched: z.number().int().min(0),
    mapped: z.number().int().min(0),
    written: z.number().int().min(0),
    status: z
      .enum(["pending", "complete", "partial", "empty", "truncated", "failed"])
      .describe(
        "Falls back to `failed` when the stored value is not one of this closed set.",
      ),
    durationMs: z.number().int().min(0),
    truncated: z.boolean(),
    reasonCode: z
      .enum([
        "collection_failed",
        "token_failed",
        "upsert_failed",
        "rollup_failed",
        "existing_page_limit",
      ])
      .nullable()
      .describe(
        "Null when the stored value is not one of this closed set, or when the resource did not fail.",
      ),
  })
  .meta({ id: "GoogleHealthResourceOutcome" });

const googleHealthSyncStatusResponse = z
  .object({
    runId: z.string().describe("Truncated to 128 chars."),
    state: z
      .enum([
        "in_progress",
        "complete",
        "partial",
        "zero",
        "truncated",
        "failed",
        "interrupted",
      ])
      .describe(
        "Falls back to `failed` when the stored value is not one of this closed set.",
      ),
    startedAt: z.string().describe("ISO instant, or empty string when unset."),
    updatedAt: z.string().describe("ISO instant, or empty string when unset."),
    terminalAt: z
      .string()
      .optional()
      .describe(
        "ISO instant the run reached a terminal state. Present only once the run has finished; absent while `state` is `in_progress`.",
      ),
    imported: z.number().int().min(0),
    failed: z.boolean(),
    resources: z
      .array(googleHealthResourceOutcome)
      .max(16)
      .describe("Per-collection outcome for this run, capped at 16 entries."),
  })
  .nullable()
  .meta({
    id: "GoogleHealthSyncStatusResponse",
    description:
      "The caller's current/most-recent Google Health sync run, or null when none has ever run. `data` carries this shape directly (not nested under a named key).",
  });

// ── Per-provider connection surfaces ─────────────────────────────────
// Nightscout / WHOOP / Withings each expose a status read plus a teardown.
// They answered iOS since v1.11 and were absent from the registry entirely,
// so nothing below is new behaviour — it is the shape the handlers already
// send, written down.

// Mirrors `IntegrationState` in `src/lib/integrations/status.ts`. The ledger
// records what the last ATTEMPT did; the verdict in `syncHealth` is what says
// whether the pipe is still alive. Both are published because they answer
// different questions and a client that reads only `state` cannot tell a row
// retrying hourly from one that stopped being tried at all.
const integrationLedgerState = z
  .enum([
    "connected",
    "error_transient",
    "error_reauth",
    "disconnected",
    "parked",
    "unknown",
  ])
  .describe(
    "Last recorded ledger state for this provider. `unknown` (added v1.38.19) is what a user who has never synced sees: the ledger row is created on the first attempt, and its absence is no claim about the connection in either direction — it used to read as `connected`, which is why a client must never treat this field as liveness. Read `syncHealth.verdict` for that, and treat `unknown` as `disconnected` anywhere a ledger state is painted.",
  );

const nightscoutConnectRequest = nightscoutConnectSchema.meta({
  id: "NightscoutConnectRequest",
  description:
    "Instance URL and optional API token. Both are trimmed before use — a trailing space or newline from a copy button reaches the instance verbatim and answers as an opaque DNS failure. `token` may be omitted or empty for a fully public instance (`AUTH_DEFAULT_ROLES=readable`). `allowPrivateHost` is accepted for older clients and ignored: only the server-side `NIGHTSCOUT_PRIVATE_ORIGINS` allowlist can authorise a private origin.",
});

const nightscoutStatusResponse = z
  .object({
    connected: z
      .boolean()
      .describe(
        "A connection exists. Not a liveness claim — a pipe dead for a fortnight still answers `true`; read `syncHealth.verdict` for that.",
      ),
    configured: z
      .boolean()
      .describe("An instance URL is stored. The connect marker."),
    hasToken: z
      .boolean()
      .optional()
      .describe(
        "Whether an API token is stored alongside the URL. A fully-public Nightscout instance needs none, so `false` is not a misconfiguration. The token itself is never returned.",
      ),
    allowPrivateHost: z
      .boolean()
      .optional()
      .describe(
        "The operator has approved this user's private-origin (RFC 1918 / loopback / link-local) Nightscout instance. False for every public instance.",
      ),
    state: integrationLedgerState.optional().meta(legacy()),
    lastSuccessAt: isoDateTime().nullable().optional(),
    lastAttemptAt: isoDateTime().nullable().optional(),
    lastError: z
      .string()
      .nullable()
      .optional()
      .meta(
        legacy(
          "Last recorded failure message, decrypted from the ledger. Null when the last attempt succeeded or none has run.",
        ),
      ),
    syncHealth: syncHealth.optional().meta(legacy()),
    health: connectionHealth
      .nullable()
      .optional()
      .describe(
        "The unified connection state. Present whenever the connection exists; null in the rare case it resolved to none. Absent on the not-connected body.",
      ),
  })
  .meta({
    id: "NightscoutStatusResponse",
    description:
      "Nightscout connection status. When nothing is configured the body is exactly `{ connected: false, configured: false }` — every other field is absent, not null. The stored instance URL is the user's own and is NOT echoed here; the API token never is.",
  });

const nightscoutTestResponse = z
  .object({
    ok: z.literal(true),
    latencyMs: z
      .number()
      .int()
      .describe("Round-trip time of the single-entry probe, in milliseconds."),
  })
  .meta({
    id: "NightscoutTestResponse",
    description:
      "A live probe that reached the configured instance and read one SGV entry. Only ever returned on success — a failed probe is an error status, never `ok: false`.",
  });

const sparkyfitnessConnectRequest = sparkyfitnessConnectSchema.meta({
  id: "SparkyFitnessConnectRequest",
  description:
    "Instance base URL (`http` or `https`, up to 2048 chars, without credentials, query or fragment) and read-only `X-API-Key` (1–512 chars). Both are trimmed and stored encrypted at rest. A private host requires its exact origin in `SPARKYFITNESS_PRIVATE_ORIGINS`.",
});

const sparkyfitnessStatusResponse = z
  .object({
    connected: z.boolean().describe("A URL and API key are stored."),
    configured: z.boolean().describe("A URL and API key are stored."),
    lastFullSyncAt: isoDateTime()
      .nullable()
      .describe(
        "When the last complete 90-day SparkyFitness pass succeeded; null before the first full pass.",
      ),
    health: connectionHealth
      .nullable()
      .describe(
        "The unified connection state. Null when not connected or when none resolved.",
      ),
  })
  .meta({
    id: "SparkyFitnessStatusResponse",
    description:
      "SparkyFitness connection status. The stored URL and API key are never returned.",
  });

const sparkyfitnessTestResponse = z
  .object({
    ok: z.literal(true),
    latencyMs: z
      .number()
      .int()
      .describe(
        "Round-trip time of the single-day food-entries probe, in milliseconds.",
      ),
  })
  .meta({
    id: "SparkyFitnessTestResponse",
    description:
      "A live probe that reached the configured SparkyFitness instance and validated a single-day food-entries payload. Only ever returned on success.",
  });

// ── Garmin Personal API ──────────────────────────────────────

const garminKeyExpiry = z
  .object({
    state: z
      .enum(["ok", "expiring", "expired", "unknown"])
      .describe(
        "`expiring` from seven days before the end, `expired` after it, `unknown` when neither Garmin nor the person said when the key ends.",
      ),
    expiresAt: isoDateTime()
      .nullable()
      .describe(
        "When the key stops working: Garmin's own figure once a token revealed it (a token is capped at the key's end in its last day), else the validity picked at connect counted from the connect. Null when unknown.",
      ),
    daysLeft: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe(
        "Whole days left, 0 on the last day. Null when unknown or expired.",
      ),
  })
  .meta({
    id: "GarminKeyExpiry",
    description:
      "When the stored Garmin Personal API key expires, resolved on the server so every client warns alike. Garmin keys are valid for 30, 90, 180 or 365 days from creation and cannot be extended; a new key replaces the old.",
  });

const garminUnavailableResources = z
  .array(z.enum(GARMIN_BACKFILL_STEPS))
  .describe(
    "Resources Garmin refuses for this account with a lasting 4xx (a menstrual-cycle summary for someone who tracks no cycle, say). Each is skipped by the sync and counts as done for the backfill; none turns the connection red. A new key clears the list.",
  );

const garminKeyExpiryRequest = garminKeyExpirySchema.meta({
  id: "GarminKeyExpiryRequest",
  description:
    "The validity picked when the key was created (30, 90, 180 or 365 days; null forgets the estimate) and, optionally, the day it was created in Garmin Connect. Without `createdOn` the validity counts from the day the key was connected.",
});

const garminConnectRequest = garminConnectSchema.meta({
  id: "GarminConnectRequest",
  description:
    "The Personal API key from Garmin Connect (Settings, Personal API), trimmed before use; `region`, the one Garmin service the key is sent to (`global` by default, `china` for Garmin's service in China); and optionally the validity picked when it was created. Garmin does not report a key's expiry, so the validity is what lets the card warn a week ahead until the key's last day reveals the real end.",
});

const garminStatusResponse = z
  .object({
    connected: z
      .boolean()
      .describe(
        "A key is stored. Not a liveness claim; read `health` for that.",
      ),
    configured: z.boolean().describe("A key is stored. The connect marker."),
    region: z.enum(["global", "china"]).optional(),
    keyExpiry: garminKeyExpiry.optional(),
    backfill: z
      .object({
        complete: z.boolean(),
        share: z.number().min(0).max(1),
      })
      .optional()
      .describe("How far the history backfill has got."),
    unavailableResources: garminUnavailableResources.optional(),
    state: integrationLedgerState.optional().meta(legacy()),
    lastSuccessAt: isoDateTime().nullable().optional(),
    lastAttemptAt: isoDateTime().nullable().optional(),
    lastError: z.string().nullable().optional().meta(legacy()),
    syncHealth: syncHealth.optional().meta(legacy()),
    health: connectionHealth
      .nullable()
      .optional()
      .describe(
        "The unified connection state. Absent on the not-connected body.",
      ),
  })
  .meta({
    id: "GarminStatusResponse",
    description:
      "Garmin connection status. When no key is stored the body is exactly `{ connected: false, configured: false }`. The key is never returned.",
  });

const garminConnectResponse = z
  .object({
    connected: z.literal(true),
    region: z.enum(["global", "china"]),
    keyExpiry: garminKeyExpiry,
  })
  .meta({ id: "GarminConnectResponse" });

const garminTestResponse = z
  .object({
    ok: z.literal(true),
    latencyMs: z
      .number()
      .int()
      .describe("Round-trip time of the key exchange, in milliseconds."),
  })
  .meta({
    id: "GarminTestResponse",
    description:
      "The stored key bought a token. Only ever returned on success; a failed probe is an error status.",
  });

const whoopCredentialsStatusResponse = z
  .object({
    hasCredentials: z
      .boolean()
      .describe(
        "Both the client id and the client secret are stored. Neither value is ever returned.",
      ),
  })
  .meta({
    id: "WhoopCredentialsStatusResponse",
    description:
      "Presence check for the per-user WHOOP BYO-key credentials. Presence only: this endpoint has no read path for the stored id or secret.",
  });

const whoopCredentialsRequest = whoopCredentialsSchema.meta({
  id: "WhoopCredentialsRequest",
  description:
    "Per-user WHOOP BYO-key credentials. Each self-hoster registers their own WHOOP developer app — the per-app authorized-user cap makes one shared app unworkable for a multi-operator product. Both values are trimmed (a trailing space from the portal's copy button reaches WHOOP verbatim and answers as 'unknown client') and stored encrypted at rest. Write-only: no endpoint reads them back.",
});

const whoopStatusResponse = z
  .object({
    connected: z
      .boolean()
      .describe("A WHOOP connection row exists and carries a WHOOP user id."),
    configured: z
      .boolean()
      .describe("Per-user BYO-key client id AND secret are both stored."),
    lastSyncedAt: isoDateTime()
      .nullable()
      .optional()
      .describe("Null when no sync has completed yet."),
    connectedAt: isoDateTime()
      .optional()
      .describe("When the connection row was created."),
    tokenExpired: z
      .boolean()
      .optional()
      .meta(
        legacy(
          "The stored access token's expiry is in the past. Read straight off the row — unlike the Withings status read, this endpoint does not refresh; the sync path refreshes lazily instead.",
        ),
      ),
    tokenExpiresAt: isoDateTime().optional(),
    backfillCompleted: z
      .boolean()
      .optional()
      .describe(
        "The self-converging history backfill has walked every collection to completion.",
      ),
    scope: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Space-separated OAuth scope string granted by WHOOP. Null on a legacy connection that predates scope tracking.",
      ),
    health: connectionHealth
      .nullable()
      .optional()
      .describe(
        "The unified connection state. Present whenever the connection exists; null in the rare case it resolved to none. Absent on the not-connected body.",
      ),
  })
  .meta({
    id: "WhoopStatusResponse",
    description:
      "WHOOP connection status. When no connection row carries a WHOOP user id the body is exactly `{ connected: false, configured }` — every other field is absent, not null.",
  });

const withingsStatusResponse = z
  .object({
    connected: z.boolean().describe("A Withings connection row exists."),
    configured: z
      .boolean()
      .describe("Per-user client id AND secret are both stored."),
    lastSyncedAt: isoDateTime().nullable().optional(),
    connectedAt: isoDateTime().optional(),
    tokenExpired: z
      .boolean()
      .optional()
      .meta(
        legacy(
          "True after a refresh attempt that did not produce a live token.",
        ),
      ),
    tokenRefreshFailed: z
      .boolean()
      .optional()
      .describe(
        "The read tried to refresh an expired token and could not — either the per-user credentials are gone or Withings refused. A permanently revoked grant additionally parks the ledger at `error_reauth` as a side effect of this read.",
      ),
    tokenExpiresAt: isoDateTime()
      .optional()
      .describe(
        "Post-refresh expiry when the read refreshed, the stored expiry otherwise.",
      ),
    scope: z
      .string()
      .nullable()
      .optional()
      .describe(
        "Comma-separated OAuth scope string from the authorisation flow. Null on a legacy connection that has never re-authed.",
      ),
    hasActivityScope: z
      .boolean()
      .optional()
      .meta(
        legacy(
          "Pre-computed convenience flag the reconnect banner reads. A null `scope` counts as missing activity.",
        ),
      ),
    health: connectionHealth
      .nullable()
      .optional()
      .describe(
        "The unified connection state. Present whenever the connection exists; null in the rare case it resolved to none. Absent on the not-connected body.",
      ),
  })
  .meta({
    id: "WithingsStatusResponse",
    description:
      "Withings connection status. When no connection row exists the body is exactly `{ connected: false, configured }` — every other field is absent, not null. Note that this read is not side-effect free: a token within 60 s of expiry is refreshed and re-persisted before the response is built, so a GET here can rotate the stored token.",
  });

// ── Shapes shared across the provider surfaces ───────────────────────

/** Every credentials GET answers exactly this, and never the values. */
const credentialsPresenceResponse = z
  .object({
    hasCredentials: z
      .boolean()
      .describe(
        "Both the client id and the client secret are stored. Neither value is ever returned by any endpoint.",
      ),
  })
  .meta({
    id: "CredentialsPresenceResponse",
    description:
      "Presence check for a provider's per-user BYO-key credentials. Presence only — the stored id and secret are write-only.",
  });

// The BYO-key request bodies. Some providers trim their inputs and some do not
// (Google Health / Withings take the string verbatim); the difference is real
// and is stated per schema rather than averaged away.

const googleHealthCredentialsRequest = googleHealthCredentialsSchema.meta({
  id: "GoogleHealthCredentialsRequest",
  description:
    "Per-user Google Health BYO-key credentials — each self-hoster registers their own Google Cloud OAuth client, because the Restricted-scope brand verification and CASA assessment are per-client. 1–200 characters each, stored encrypted, never read back. NOT trimmed.",
});

const ouraCredentialsRequest = ouraCredentialsSchema.meta({
  id: "OuraCredentialsRequest",
  description:
    "Per-user Oura BYO-key credentials. Trimmed on the way in, because a trailing space from the portal's copy button reaches Oura verbatim and answers as 'unknown client'. Stored encrypted, never read back. Leaving these unset is valid: the integration then falls back to the operator's shared env app.",
});

const polarCredentialsRequest = polarCredentialsSchema.meta({
  id: "PolarCredentialsRequest",
  description:
    "Per-user Polar AccessLink BYO-key credentials. Trimmed on the way in. Stored encrypted, never read back. Leaving these unset falls back to the operator's shared env app.",
});

const stravaCredentialsRequest = stravaCredentialsSchema.meta({
  id: "StravaCredentialsRequest",
  description:
    "Per-user Strava BYO-key credentials. Strava caps every newly-created API app at athlete capacity 1, so one shared app cannot serve several self-hosters and each registers their own. Trimmed on the way in. Stored encrypted, never read back. Leaving these unset falls back to the operator's shared env app.",
});

const withingsCredentialsRequest = withingsCredentialsSchema.meta({
  id: "WithingsCredentialsRequest",
  description:
    "Per-user Withings BYO-key credentials, 1–200 characters each, stored encrypted at rest and never read back. NOT trimmed.",
});

const updatedAck = z.object({ updated: z.literal(true) });
const deletedAck = z.object({ deleted: z.literal(true) });
const disconnectedAck = z.object({ disconnected: z.literal(true) });

/** Body refusals shared by every `safeJson(request, { maxBytes: 64 * 1024 })`. */
const jsonBody64k = {
  "400": {
    description: "Body is not parseable JSON.",
    content: { "application/json": { schema: errorEnvelope } },
  },
  "413": {
    description: "Body exceeds 64 KiB.",
    content: { "application/json": { schema: errorEnvelope } },
  },
  "415": {
    description: "Content-Type is not `application/json`.",
    content: { "application/json": { schema: errorEnvelope } },
  },
};

const credentialsRejected422 = {
  "422": {
    description:
      "`clientId` and `clientSecret` are both required and each must be 1–200 characters. The envelope carries a single fixed message, not per-field issues.",
    content: { "application/json": { schema: errorEnvelope } },
  },
};

/**
 * The token probe under `/api/<provider>/test` (Nightscout / Oura / Polar /
 * Strava). Bare success — no `lastSyncedAt`, which is the difference from the
 * same-named probe under `/api/integrations/<provider>/test`.
 */
const providerProbeResponse = z
  .object({
    ok: z.literal(true),
    latencyMs: z
      .number()
      .int()
      .describe("Round-trip time of the probe request, in milliseconds."),
  })
  .meta({
    id: "ProviderProbeResponse",
    description:
      "A probe that reached the provider with the stored grant. Only ever returned on success — a failed probe is an error status, never `ok: false`.",
  });

/**
 * The probe under `/api/integrations/<provider>/test` (Google Health / WHOOP /
 * Withings). Same idea, one field more.
 */
const integrationProbeResponse = z
  .object({
    ok: z.literal(true),
    lastSyncedAt: isoDateTime()
      .nullable()
      .describe(
        "The connection row's last successful sync; null when it has never synced. Present here and absent from the `/api/<provider>/test` family — the one shape difference between the two probe families.",
      ),
    latencyMs: z.number().int(),
  })
  .meta({
    id: "IntegrationProbeResponse",
    description:
      "A probe that reached the provider with a freshly-resolved access token, plus the connection's last sync instant.",
  });

/**
 * The 502 both probe families answer, with the error-code set they share.
 *
 * The set is identical across Google Health / Oura / Polar / Strava / WHOOP /
 * Withings. Two providers add one code of their own and say so on their
 * own path: Nightscout adds `url_not_public`, Withings adds
 * `upstream_invalid_json`.
 */
const probeFailure502 = {
  "502": {
    description:
      "The probe did not complete. `meta.errorCode` names the class: `credentials_rejected` (the provider answered 401/403 — the stored grant is gone), `rate_limited` (the PROVIDER answered 429, which is not this endpoint's own limiter), `upstream_error` (5xx), `timeout` (no answer within 5 s), `connection_failed` (everything else). The message is fixed per class; the upstream body never reaches the client.",
    content: { "application/json": { schema: errorEnvelope } },
  },
};

const probeNotConfigured422 = {
  "422": {
    description:
      "No usable connection for this provider — nothing stored, or the stored grant could no longer be resolved into an access token. `meta.errorCode` = `not_configured`.",
    content: { "application/json": { schema: errorEnvelope } },
  },
};

const selfRateLimited429 = {
  "429": {
    description:
      "More than 5 requests in 60 s from this user. `meta.errorCode` = `rate_limited_self` — this is the local limiter, distinct from a `rate_limited` 502 which is the provider's.",
    content: { "application/json": { schema: errorEnvelope } },
  },
};

/**
 * The manual-sync body. Every sync route reads it through the same helper, and
 * the helper separates three cases the old per-route copies collapsed into one:
 * an ABSENT body is an incremental run, a body that is present and unparseable
 * is a 400, and a body that is present and fails this schema is a 422.
 */
const syncTriggerRequest = z
  .object({
    fullSync: z
      .boolean()
      .optional()
      .describe(
        "`true` walks full history; `false` or omitted runs the incremental sync. A non-boolean here is refused with 422 — it is NOT read as `false`.",
      ),
  })
  .meta({
    id: "SyncTriggerRequest",
    description:
      'Optional flag-only body for a manual sync. Omit the body entirely (or send `{}`) for an incremental run — that is the documented shape and it keeps working. A body that IS present must be valid: unparseable JSON is 400, and a body failing this schema is 422 with the multi-issue envelope. This matters because it used to be neither: `{ "fullSync": "true" }` was silently read as `false` and answered 200, so a client that asked for full history and mistyped the value was told the run it never requested had succeeded. Unknown keys are still ignored.',
  });

const syncTriggerOutcome = z
  .object({
    imported: z
      .number()
      .int()
      .describe("Rows that reached the database this run."),
    failed: z.boolean().describe("True when any part of the run did not land."),
    outcome: z
      .enum(["empty", "failed", "partial", "success"])
      .describe(
        'Server-resolved tone, never derived from the HTTP status: a run where everything was refused still answers 200 with `outcome: "failed"`.',
      ),
    fullSync: z.boolean().describe("Echo of the flag this run used."),
  })
  .meta({
    id: "SyncTriggerOutcome",
    description:
      "The result of a manual sync trigger, with the flag echoed back so a client can tell an incremental run from a full one in the response alone.",
  });

const googleHealthSyncOutcome = syncTriggerOutcome
  .extend({
    runId: z
      .string()
      .optional()
      .describe("Truncated to 128 chars. Absent when the run produced none."),
    state: z
      .enum([
        "in_progress",
        "complete",
        "partial",
        "zero",
        "truncated",
        "failed",
        "interrupted",
      ])
      .optional(),
    resources: z
      .array(googleHealthResourceOutcome)
      .max(16)
      .optional()
      .describe(
        "Per-collection outcome, capped at 16 entries and re-sanitised on the way out exactly as the status endpoint does.",
      ),
  })
  .meta({
    id: "GoogleHealthSyncOutcome",
    description:
      "The Google Health manual-sync result: the shared outcome plus the run identity and the per-collection breakdown.",
  });

const resumeResponse = z
  .object({
    resumed: z.literal(true),
    wasParked: z
      .boolean()
      .describe(
        "Whether the ledger was actually parked before this call. False means the call changed nothing — render it as a no-op rather than a 'resumed' confirmation.",
      ),
  })
  .meta({
    id: "IntegrationResumeResponse",
    description:
      "The result of clearing a park. Idempotent: a second call answers 200 with `wasParked: false` and writes no further audit row.",
  });

/**
 * The connection-row status shape of Google Health. WHOOP's is the same minus
 * nothing and plus nothing, but it is declared separately above because it
 * predates this batch and iOS reads it by its own component name.
 */
function connectionStatusShape() {
  return {
    connected: z.boolean().describe("A connection row exists."),
    configured: z
      .boolean()
      .describe("Per-user BYO-key client id AND secret are both stored."),
    lastSyncedAt: isoDateTime().nullable().optional(),
    connectedAt: isoDateTime().optional(),
    tokenExpired: z
      .boolean()
      .optional()
      .meta(
        legacy(
          "Read straight off the row — this endpoint does not refresh; the sync path refreshes lazily.",
        ),
      ),
    tokenExpiresAt: isoDateTime().optional(),
    backfillCompleted: z
      .boolean()
      .optional()
      .describe("The history backfill has walked every collection."),
    scope: z
      .string()
      .nullable()
      .optional()
      .describe(
        "OAuth scope string granted at authorisation. Null on a legacy connection that predates scope tracking.",
      ),
    health: connectionHealth
      .nullable()
      .optional()
      .describe(
        "The unified connection state. Present whenever the connection exists; null in the rare case it resolved to none. Absent on the not-connected body.",
      ),
  };
}

const googleHealthStatusResponse = z
  .object({
    ...connectionStatusShape(),
    backfillEnded: googleHealthBackfillEnded.optional(),
    needsReauth: z
      .boolean()
      .optional()
      .meta(
        legacy(
          "The stored refresh token was rejected with `invalid_grant` — Google expires it after 7 days while the OAuth client is in Testing publishing mode, and a user-revoked grant lands here too. Distinct from `parked` and from `disconnected`: the connection still exists, it just cannot mint a token until the user reconnects. Only Google Health has this field.",
        ),
      ),
  })
  .meta({
    id: "GoogleHealthStatusResponse",
    description:
      "Google Health connection status. When no connection row exists the body is exactly `{ connected: false, configured }` — every other field is absent, not null. Pure read.",
  });

/**
 * Oura / Polar / Strava share one status shape. They differ from the
 * connection-row providers in that `configured` MIRRORS `connected` rather than
 * reporting credentials: there is no "credentials saved but disconnected" state
 * on these three, and `hasOwnCredentials` is the field that reports the BYO
 * pair instead.
 */
const oauthProviderStatusResponse = z
  .object({
    connected: z.boolean().describe("An access token is stored."),
    configured: z
      .boolean()
      .describe(
        "Mirrors `connected` exactly on these three providers. It is NOT a credentials marker — read `hasOwnCredentials` for that.",
      ),
    available: z
      .boolean()
      .describe(
        "Usable OAuth client credentials resolve for this user: the per-user BYO pair first, then the operator's shared env app. False means the connect button cannot work at all.",
      ),
    hasOwnCredentials: z
      .boolean()
      .describe("The user has stored their own BYO client id and secret."),
    state: integrationLedgerState.optional().meta(legacy()),
    lastSuccessAt: isoDateTime().nullable().optional(),
    lastAttemptAt: isoDateTime().nullable().optional(),
    lastError: z.string().nullable().optional().meta(legacy()),
    syncHealth: syncHealth.optional().meta(legacy()),
    health: connectionHealth
      .nullable()
      .optional()
      .describe(
        "The unified connection state. Present whenever the connection exists; null in the rare case it resolved to none. Absent on the not-connected body.",
      ),
  })
  .meta({
    id: "OAuthProviderStatusResponse",
    description:
      "Connection status for an OAuth provider whose grant lives on the user row (Oura / Polar / Strava). When no token is stored the body is exactly `{ connected: false, configured: false, available, hasOwnCredentials }` — the ledger fields are absent, not null. Tokens and client secrets are never returned. Pure read.",
  });

// ── The list rows (`GET /api/integrations/overview`) ─────────────────

const integrationOverviewItem = z
  .object({
    key: z
      .enum([...OVERVIEW_SOURCE_KEYS, ...OVERVIEW_CHANNEL_KEYS])
      .describe(
        "Which integration the row describes. `document-sources` is the Paperless-ngx / Papra connection set; `apns` is the iPhone app's push channel, set up by the app.",
      ),
    group: z
      .enum(["source", "channel"])
      .describe(
        "Data source (data comes in) or delivery channel (reminders go out).",
      ),
    setUp: z
      .boolean()
      .describe(
        "Something is stored for it: a connection, the person's own app credentials, a set-up folder, or a channel row. The settings list shows exactly the rows where this is true.",
      ),
    status: z
      .enum(OVERVIEW_STATUSES)
      .nullable()
      .describe(
        "The one status word, decided here: `active` (working), `error` (set up, but nothing arrives or goes out) or `off` (set up and switched off, or not connected). Null exactly when `setUp` is false. Render it as it comes; never derive it from other fields.",
      ),
    reason: z
      .enum([...CONNECTION_HEALTH_REASONS, ...OVERVIEW_REASONS])
      .nullable()
      .describe(
        "Why the row reads as it does. For a connected source it is the connection-health reason (see `ConnectionHealth.reason`). The own codes: `not_connected` (credentials or a folder stored, no connection), `paused` (the person switched it off), `switched_off` (a channel the person turned off), `auto_disabled` (the dispatcher turned a channel off after a hard refusal), `sending_paused` (a channel waiting out a cooldown), `delivery_failing` (a channel whose latest send failed). Null for an active channel and for a row not set up.",
      ),
    lastAt: isoDateTime()
      .nullable()
      .describe(
        "When it last worked: the last successful sync for a source, the last delivered message for a channel.",
      ),
    offered: z
      .boolean()
      .describe(
        "The server can offer it to this account: the operator switch for Telegram, ntfy and Web Push, a mail transport for email, the environment module for Dawarich, the operator's origin list and the documents module for document sources. Always false for `apns`. A row neither set up nor offered is not shown.",
      ),
    setupNote: z
      .enum(OVERVIEW_SETUP_NOTES)
      .nullable()
      .describe(
        "`own_credentials`: no usable app credentials resolve on this server, so connecting first needs the person's own client id and secret. Null otherwise.",
      ),
  })
  .meta({ id: "IntegrationOverviewItem" });

const integrationOverview = z
  .object({
    items: z
      .array(integrationOverviewItem)
      .describe("Every source, then every channel, always, in display order."),
    fitbitRemovalNotice: z
      .boolean()
      .describe(
        "The same flag as on `GET /api/integrations/status`: the account held a Fitbit connection when the integration was removed and has not dismissed the note. The list page reads it here, so it needs no second read of the connection facts.",
      ),
  })
  .meta({ id: "IntegrationOverview" });

// ── The consolidated envelope (`GET /api/integrations/status`) ───────

const consecutiveFailuresByKind = z
  .object({
    transient: z.number().int(),
    reauth_required: z.number().int(),
    persistent: z.number().int(),
  })
  .nullable()
  .meta(
    legacy(
      "Per-kind consecutive-failure counters, or null when the row has never written a bucket payload. Compare against the top-level `threshold` to know how close the provider is to the operator alert.",
    ),
  );

const integrationEnvelopeEntry = z
  .object({
    integration: z
      .enum([
        "withings",
        "whoop",
        "google-health",
        "polar",
        "oura",
        "strava",
        "nightscout",
        "dawarich",
        "garmin",
        "health-connect-remote",
        "sparkyfitness",
      ])
      .describe(
        "Which provider this entry describes. `health-connect-remote` is the scheduled Health Connect export fetched from a WebDAV or Nextcloud folder (`/api/import/health-connect-remote`): `configured` when a folder is set up, `connected` when it is also switched on. A refused user name or app password reads as `reauth_required`; the fix is a new password on that route, not an OAuth reconnect.",
      ),
    state: integrationLedgerState.meta(legacy()),
    lastSuccessAt: isoDateTime().nullable(),
    lastAttemptAt: isoDateTime().nullable(),
    lastError: z.string().nullable().meta(legacy()),
    consecutiveFailuresByKind,
    syncHealth: syncHealth.meta(legacy()),
    metricFreshness: z
      .array(metricFreshnessEntry)
      .describe(
        "Per-metric-type freshness for this provider's data. Empty when the provider has delivered nothing — and also empty when the freshness read failed, because the endpoint degrades to no data rather than failing the whole envelope. Read the top-level `metricFreshnessDegraded` to tell those two apart before rendering an empty list as 'nothing has gone quiet'.",
      ),
    connected: z.boolean(),
    configured: z.boolean(),
    connectedAt: isoDateTime().nullable().optional(),
    legacyLastSyncedAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "The connection row's own last-sync instant, for legacy connections established before the ledger existed. Not present on the three user-row OAuth providers or on Nightscout.",
      ),
    tokenExpiresAt: isoDateTime().nullable().optional(),
    tokenExpired: z
      .boolean()
      .nullable()
      .optional()
      .meta(legacy("Null — not false — when there is no connection to judge.")),
    backfillCompleted: z.boolean().nullable().optional(),
    backfillEnded: googleHealthBackfillEnded
      .optional()
      .describe(
        "Google Health only. Data types whose history backfill ended before the beginning of their history, with where and why.",
      ),
    scope: z.string().nullable().optional().describe("Withings only."),
    hasActivityScope: z.boolean().optional().meta(legacy("Withings only.")),
    planUnavailable: z
      .array(z.enum(WITHINGS_PLAN_FEATURES))
      .optional()
      .meta(
        legacy(
          "Withings only. The readings this connection's Withings API plan withholds (status 277 since the 2026-10-12 plan split), deduplicated and in display order. Empty when the plan refuses nothing. The sync skips these and keeps importing everything else; the list refreshes when the weekly re-probe asks again.",
        ),
      ),
    needsReauth: z.boolean().optional().meta(legacy("Google Health only.")),
    available: z.boolean().optional().describe("Oura / Polar / Strava only."),
    hasOwnCredentials: z
      .boolean()
      .optional()
      .describe("Oura / Polar / Strava only."),
    scopeReconnect: z
      .array(z.enum(OURA_SCOPE_GATED_COLLECTIONS))
      .optional()
      .meta(
        legacy(
          "Oura only. Collections the stored grant does not cover: Oura refused them for a missing scope (named in its 401, or inferred when sibling collections succeeded with the same token), or the scopes Oura reported at connect leave theirs out. Not a failure and not counted toward the reconnect threshold; one reconnect asks for the missing scopes. Empty when the grant covers everything HealthLog reads.",
        ),
      ),
    hasToken: z.boolean().optional().describe("Nightscout only."),
    allowPrivateHost: z.boolean().optional().describe("Nightscout only."),
    region: z
      .enum(["global", "china"])
      .nullable()
      .optional()
      .describe(
        "Garmin only. Which Garmin service accepted the stored key; null when no key is stored.",
      ),
    keyExpiry: garminKeyExpiry
      .nullable()
      .optional()
      .describe("Garmin only. Null when no key is stored."),
    backfillShare: z
      .number()
      .min(0)
      .max(1)
      .nullable()
      .optional()
      .describe(
        "Garmin only. Share of the history walk done, 0 to 1; 1 once `backfillCompleted`. Null when no key is stored.",
      ),
    unavailableResources: garminUnavailableResources
      .nullable()
      .optional()
      .describe("Garmin only. Null when no key is stored."),
    health: connectionHealth
      .nullable()
      .describe(
        "The unified connection state, null when the provider is not connected. It supersedes `state`, `lastError`, `consecutiveFailuresByKind`, `syncHealth`, `tokenExpired`, `needsReauth`, `hasActivityScope`, `planUnavailable` and `scopeReconnect` on this entry; those nine are deprecated and still served for clients that predate `health`.",
      ),
  })
  .meta({
    id: "IntegrationStatusEntry",
    description:
      "One provider's entry in the consolidated envelope: the ledger core and the liveness verdict, which every entry carries, plus the extras that provider has. The optional fields are not optional per request — each is present exactly for the providers named in its description and absent for the rest, so branch on `integration`, not on presence.",
  });

const integrationStatusEnvelope = z
  .object({
    threshold: z
      .number()
      .int()
      .describe(
        "Consecutive persistent failures at which the operator is alerted. Operator-level, configurable via env.",
      ),
    fitbitRemovalNotice: z
      .boolean()
      .describe(
        "The account held a Fitbit connection when the Fitbit integration was removed (Google turned the Fitbit Web API off on 2026-10-30) and has not dismissed the note about it. Clients show the note while true; `POST /api/integrations/fitbit-removal-notice/dismiss` clears it.",
      ),
    metricFreshnessDegraded: z
      .boolean()
      .describe(
        "The per-metric freshness query failed, so EVERY entry's `metricFreshness` is an empty array regardless of what the record actually holds. One flag rather than one per entry, because it is a single query for every provider: it fails for all of them or for none. When true, render the freshness section as unavailable rather than as 'no metric has gone quiet' — the two used to be indistinguishable on the wire, which turned the honesty signal into the thing it was built to prevent. The rest of the envelope is unaffected and still complete.",
      ),
    integrations: z
      .array(integrationEnvelopeEntry)
      .describe(
        "All eleven providers, always, in the fixed order withings, whoop, google-health, polar, oura, strava, nightscout, dawarich, garmin, health-connect-remote, sparkyfitness. A provider the user has never touched still appears, with `connected: false` and the ledger state `unknown` — absence from this list never means anything, because nothing is ever absent from it.",
      ),
  })
  .meta({
    id: "IntegrationStatusEnvelope",
    description:
      "The one read behind the integrations settings surface. It carries every field the per-provider status routes carry, so a client has the choice of one round-trip per provider or this one; the per-provider routes remain for callers that want a single provider.",
  });

const syncExclusionSource = z.enum(SYNC_EXCLUSION_SOURCES);

const syncExclusionRule = z
  .object({
    id: z.string(),
    type: measurementTypeEnum,
    from: isoDateTime()
      .nullable()
      .describe(
        "Start of the ignored range; null with `to` when the metric is switched off.",
      ),
    to: isoDateTime().nullable(),
  })
  .meta({ id: "SyncExclusionRule" });

const syncExclusionList = z
  .object({
    source: syncExclusionSource,
    types: z
      .array(measurementTypeEnum)
      .describe(
        "The metrics this source has stored for the account, and any a rule names.",
      ),
    rules: z.array(syncExclusionRule),
  })
  .meta({ id: "SyncExclusionList" });

const addSyncExclusionBody = z
  .object({
    source: syncExclusionSource,
    type: measurementTypeEnum,
    from: isoDateTime().optional(),
    to: isoDateTime().optional(),
  })
  .meta({
    id: "AddSyncExclusionRequest",
    description:
      "No `from` and `to`: the metric is switched off for the source. Both: readings of the metric measured in `[from, to]` are ignored.",
  });

const addSyncExclusionResult = z
  .object({
    id: z.string(),
    hidden: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Readings already stored in the range, now deleted for the person.",
      ),
  })
  .meta({ id: "AddSyncExclusionResult" });

export const integrationPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/integrations/sync-exclusions": {
    get: {
      tags: ["Integrations"],
      summary: "List what one integration keeps out of the sync",
      description:
        "The metrics the source has stored for the account, and the person's rules for it: a metric switched off (`from` and `to` null) or a date range of a metric ignored. Every sync drops a matching reading before it is stored; the batch routes answer such an entry `skipped` with reason `excluded`. Own record only: a cookie session or a wildcard token.",
      requestParams: { query: z.object({ source: syncExclusionSource }) },
      responses: {
        "200": {
          description: "The metrics and the rules.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                syncExclusionList,
                "SyncExclusionListResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      tags: ["Integrations"],
      summary: "Switch a metric off, or ignore a date range of it",
      description:
        "Adds a rule for one source and metric. A date range also deletes, as the person's own deletion, the readings of that metric already stored from that source in the range: they stay deleted, and no later correction from the provider writes them back. Where such a reading had replaced its copy from the maker's app in Apple Health, the copy is live again (since v1.51.0). Switching a metric off keeps what is stored. The same rule twice answers the existing one, and a range saved again hides what it holds again. Own record only: a cookie session or a wildcard token.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: addSyncExclusionBody } },
      },
      responses: {
        "200": {
          description:
            "The rule existed already. `hidden` counts what its range held again.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                addSyncExclusionResult,
                "AddSyncExclusionExisting",
              ),
            },
          },
        },
        "201": {
          description: "Rule added.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                addSyncExclusionResult,
                "AddSyncExclusionResponse",
              ),
            },
          },
        },
        "409": {
          description: `The account already keeps ${MAX_SYNC_EXCLUSIONS} rules. \`meta.errorCode\` = \`integrations.sync-exclusions.limit_reached\`.`,
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/integrations/sync-exclusions/{id}": {
    delete: {
      tags: ["Integrations"],
      summary: "Remove a sync exclusion",
      description:
        "Switches the metric back on, or stops ignoring the range. Readings a range hid stay deleted, and an Apple Health copy that came back for one stays; what syncs from now on is stored again. Another account's rule answers 404.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        "200": {
          description: "Removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.literal(true) }),
                "DeleteSyncExclusionResponse",
              ),
            },
          },
        },
        "404": {
          description: "No such rule on this account.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/integrations/healthkit": {
    get: {
      tags: ["Integrations"],
      summary: "Read the HealthKit integration config",
      description:
        "Returns the resolved per-metric HealthKit config — the default metric set merged with the user's stored overrides — plus the last HealthKit sync instant. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Resolved HealthKit config.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                healthKitConfigResponse,
                "HealthKitConfigEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    patch: {
      tags: ["Integrations"],
      summary: "Update the HealthKit integration config",
      description:
        "Merges the supplied entries into the stored config by `id` (unknown ids are ignored) and returns the resolved config (defaults merged) so the client always sees a complete metric list. `lastSyncedAt` is null on the echo. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: healthKitPatchRequest },
        },
      },
      responses: {
        "200": {
          description: "Updated + resolved HealthKit config.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                healthKitConfigResponse,
                "HealthKitConfigPatchEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/oura/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger an on-demand Oura sync",
      description:
        "Runs the same sync entry point the hourly cron uses. No body: the window is derived from the newest row already held, not a client-supplied lookback. Rate-limited 5 requests / 60s per user.",
      responses: {
        "200": {
          description: "Sync run complete.",
          content: {
            "application/json": {
              schema: dataEnvelope(providerSyncOutcome, "OuraSyncEnvelope"),
            },
          },
        },
        "502": {
          description:
            "The sync failed upstream. The classified failure is already recorded on the `oura` ledger; the response body carries no upstream detail.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/polar/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger an on-demand Polar sync",
      description:
        "Runs both Polar legs (vitals then workouts) through the same entry point the hourly poll uses, each with its own failure recording. No body: there is no full-history arm to call. Rate-limited 5 requests / 60s per user.",
      responses: {
        "200": {
          description: "Sync run complete.",
          content: {
            "application/json": {
              schema: dataEnvelope(providerSyncOutcome, "PolarSyncEnvelope"),
            },
          },
        },
        "502": {
          description:
            "The sync failed upstream. The classified failure is already recorded on the `polar` ledger; the response body carries no upstream detail.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/strava/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger an on-demand Strava sync",
      description:
        "Incremental from the stored Strava cursor (`stravaLastActivityAt` minus an overlap) — a manual run picks up wherever the last one stopped. No body and no full-history arm; deep history belongs to the connect-time backfill queue. `failed` is always `false` on a 200: the underlying walk rethrows on the first row error rather than settling partially, so reaching a 200 means every fetched activity was written. Rate-limited 5 requests / 60s per user.",
      responses: {
        "200": {
          description: "Sync run complete.",
          content: {
            "application/json": {
              schema: dataEnvelope(providerSyncOutcome, "StravaSyncEnvelope"),
            },
          },
        },
        "502": {
          description:
            "The sync failed upstream. The classified failure is already recorded on the `strava` ledger; the response body carries no upstream detail.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/nightscout/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger an on-demand Nightscout sync",
      description:
        "Pulls the recent SGV window from the configured Nightscout instance. No body: there is no full-history arm to call. The error body is always a fixed message, never the caught error's own — a Nightscout base URL carries its API token as a query parameter, so an upstream message could leak it. Rate-limited 5 requests / 60s per user.",
      responses: {
        "200": {
          description: "Sync run complete.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                providerSyncOutcome,
                "NightscoutSyncEnvelope",
              ),
            },
          },
        },
        "502": {
          description:
            "The sync failed upstream. The classified failure is already recorded on the `nightscout` ledger; the response body carries no upstream detail.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The configured Nightscout origin is private (RFC 1918 / loopback / link-local) and the server operator has not approved private-origin access for this deployment.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/google-health/sync/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's Google Health sync progress",
      description:
        'Returns only the authenticated user\'s own bounded current/most-recent sync run; there is no way to address another run or another connection\'s progress by query parameter (query parameters are ignored by construction). Every field is re-clamped and re-checked against its closed enum on read, so a malformed or legacy stored blob degrades to safe defaults (e.g. `state: "failed"`, `resource: "unknown"`) rather than reaching the client verbatim. Auth via cookie or Bearer.',
      responses: {
        "200": {
          description:
            "The current/most-recent run, or `data: null` when none has ever run.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                googleHealthSyncStatusResponse,
                "GoogleHealthSyncStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/nightscout/connect": {
    post: {
      tags: ["Integrations"],
      summary: "Connect (or update) the caller's Nightscout instance",
      description:
        "Validates the URL and token with a live single-entry probe BEFORE storing anything, so a wrong token, an unreachable instance or an unapproved private origin surfaces here rather than on the first cron tick. On success the URL and token are encrypted at rest, the `nightscout` ledger is reset to connected, and a first sync is enqueued best-effort. Re-sending replaces the stored values; there is no partial update. Body capped at 16 KiB, rate-limited 10 requests / 60 s per user. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: nightscoutConnectRequest },
        },
      },
      responses: {
        "200": {
          description: "The instance answered the probe and was stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ connected: z.literal(true) }),
                "NightscoutConnectEnvelope",
              ),
            },
          },
        },
        "400": {
          description: "Body is not parseable JSON.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 16 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The URL failed validation, the origin is private and the operator has not approved it (`meta.errorCode` = `private_origin_not_approved` or `invalid_origin`), Nightscout rejected the token, or the instance could not be reached. Nothing was written. The message is fixed per class and never the upstream error's own: a Nightscout base URL carries its API token as a query parameter.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 10 connection attempts in 60 s from this user.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/nightscout/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's Nightscout connection status",
      description:
        "Returns the connect marker plus the shared `nightscout` ledger snapshot and the server-resolved liveness verdict, so the Settings card and the iOS client paint the same pill from one read. The stored API token is never returned — `hasToken` reports its presence and nothing more. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                nightscoutStatusResponse,
                "NightscoutStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/nightscout/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the configured Nightscout instance",
      description:
        "Pulls a single SGV entry through the same client the sync uses, to re-validate the stored URL and token without waiting for a sync window. No body. Nothing is written: this neither ingests the entry nor touches the ledger. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The probe reached the instance.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                nightscoutTestResponse,
                "NightscoutTestEnvelope",
              ),
            },
          },
        },
        "502": {
          description:
            "The probe did not complete. `meta.errorCode` names the class: `credentials_rejected` (401/403 from Nightscout), `rate_limited` (429 from Nightscout — distinct from this endpoint's own 429), `upstream_error` (5xx), `timeout` (no answer within 5 s), `url_not_public` (the stored origin resolves to a private host and the operator has not approved it), `connection_failed` (everything else). The message is fixed per class and never the caught error's own: a Nightscout base URL carries its API token as a query parameter, so an upstream message could leak it.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "No Nightscout instance is configured for this user. `meta.errorCode` = `not_configured`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 5 probes in 60 s from this user. `meta.errorCode` = `rate_limited_self` — this is the local limiter, not Nightscout's.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/garmin/connect": {
    post: {
      tags: ["Integrations"],
      summary: "Connect (or replace) the caller's Garmin Personal API key",
      description:
        "Validates the key by buying a token with it BEFORE storing anything, at the one Garmin service `region` names; the key is never sent to the other. On success the key is encrypted at rest, the region that accepted it and the key's expiry are noted, the history backfill is reopened, the `garmin` ledger is reset to connected, and a first sync plus the backfill are enqueued best-effort. Re-sending replaces the key. The key is never logged or echoed. Body capped at 16 KiB, rate-limited 10 requests / 60 s per user. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: garminConnectRequest } },
      },
      responses: {
        "200": {
          description: "Garmin accepted the key and it was stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                garminConnectResponse,
                "GarminConnectEnvelope",
              ),
            },
          },
        },
        "400": {
          description: "Body is not parseable JSON.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 16 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The body failed validation, or Garmin did not accept the key (`meta.errorCode` = `garmin.key_refused`), is limiting requests (`garmin.rate_limited`), or could not be reached (`garmin.unreachable`). Nothing was written.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 10 connection attempts in 60 s from this user.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/garmin/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's Garmin connection status",
      description:
        "Returns the connect marker, the key's expiry, the backfill progress, the shared `garmin` ledger snapshot and the unified connection state. The key is never returned. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                garminStatusResponse,
                "GarminStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/garmin/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger an on-demand Garmin sync",
      description:
        "Reads the recent window of daily summaries, sleep, HRV, weigh-ins and activities (and today's menstrual-cycle summary) with the stored key. History beyond the window is the backfill's. No body. Rate-limited 5 requests / 60 s per user.",
      responses: {
        "200": {
          description: "Sync run complete.",
          content: {
            "application/json": {
              schema: dataEnvelope(providerSyncOutcome, "GarminSyncEnvelope"),
            },
          },
        },
        "502": {
          description:
            "The sync failed upstream. The classified failure is already recorded on the `garmin` ledger.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Garmin no longer accepts the stored key (`meta.errorCode` = `garmin.key_refused`): it expired or was revoked. A new key is the only fix.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/garmin/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the stored Garmin key",
      description:
        "Buys one token with the stored key through the same exchange the sync uses. Nothing is written. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The key bought a token.",
          content: {
            "application/json": {
              schema: dataEnvelope(garminTestResponse, "GarminTestEnvelope"),
            },
          },
        },
        "502": {
          description:
            "The probe did not complete. `meta.errorCode` names the class: `credentials_rejected` (the key was refused), `rate_limited` (Garmin's 429), `upstream_error` (5xx), `timeout`, `connection_failed`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "No Garmin key is stored. `meta.errorCode` = `not_configured`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 5 probes in 60 s from this user. `meta.errorCode` = `rate_limited_self`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/garmin/key-expiry": {
    patch: {
      tags: ["Integrations"],
      summary: "Correct when the stored Garmin key expires",
      description:
        "Sets the stored key's expiry from the validity picked when it was created, counted from `createdOn` or else from the day it was connected, without pasting the key again. Nothing is sent to Garmin. Rate-limited 20 requests / 60 s per user. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: garminKeyExpiryRequest } },
      },
      responses: {
        "200": {
          description: "The expiry was stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ keyExpiry: garminKeyExpiry }),
                "GarminKeyExpiryEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "No Garmin key is stored.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/garmin/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's Garmin key",
      description:
        "Clears the stored key, its region, expiry and backfill progress, and parks the `garmin` ledger at `disconnected`. Rows already imported stay. The key keeps working at Garmin until revoked there. No body. Rate-limited 20 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was cleared.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ disconnected: z.literal(true) }),
                "GarminDisconnectEnvelope",
              ),
            },
          },
        },
        "404": {
          description: "No Garmin key to clear.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/nightscout/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's Nightscout instance",
      description:
        "Clears the stored URL, token and private-host approval, and parks the `nightscout` ledger at `disconnected`. Glucose rows already ingested are left in place — this stops future syncs, it does not delete history. No body. Rate-limited 20 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was cleared.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ disconnected: z.literal(true) }),
                "NightscoutDisconnectEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No Nightscout connection to clear. Note that this is NOT an idempotent no-op: a second disconnect answers 404 rather than 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/sparkyfitness/connect": {
    post: {
      tags: ["Integrations"],
      summary: "Connect (or update) the caller's SparkyFitness instance",
      description:
        "Validates the URL against `SPARKYFITNESS_PRIVATE_ORIGINS` and probes the instance with a single-day food-entries read BEFORE storing anything. On success the URL and read-only API key are encrypted at rest, the `sparkyfitness` ledger is reset to connected, and the first 90-day month-by-month sync is enqueued best-effort. Behind the opt-in `nutrients` module. Body capped at 4 KiB, rate-limited 10 requests / 60 s per user. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: sparkyfitnessConnectRequest },
        },
      },
      responses: {
        "200": {
          description: "The instance answered the probe and was stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ connected: z.literal(true) }),
                "SparkyFitnessConnectEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        "400": {
          description: "Body is not parseable JSON.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 4 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed (`sparkyfitness.invalid`), the address is public and plain http (`sparkyfitness.https_required`), the origin is private and unapproved (`private_origin_not_approved` or `private_origin_not_grantable`), the key was refused (`sparkyfitness.credentials_rejected`), or the instance could not be reached (`sparkyfitness.unreachable`). Nothing was written.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than 10 connection attempts in 60 s from this user (`meta.errorCode` = `sparkyfitness.rate_limited`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/sparkyfitness/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's SparkyFitness connection status",
      description:
        "Returns the connect marker, the last completed 90-day pass instant, and the unified connection health. Stored URL and API key are never returned. Behind the opt-in `nutrients` module. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                sparkyfitnessStatusResponse,
                "SparkyFitnessStatusEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        ...stdResponses,
      },
    },
  },
  "/api/sparkyfitness/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the configured SparkyFitness instance",
      description:
        "Reads today's food-entries range through the same client the sync uses to confirm the stored URL and read-only API key still work. Nothing is written and the ledger is untouched. Behind the opt-in `nutrients` module. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The probe reached the instance.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                sparkyfitnessTestResponse,
                "SparkyFitnessTestEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        "502": {
          description:
            "The probe did not complete. `meta.errorCode` names the class: `credentials_rejected` (401/403), `rate_limited` (429 from SparkyFitness), `upstream_error` (5xx), `timeout` (no answer within 5 s), `url_not_public` (unapproved private host), `connection_failed` (everything else).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        ...probeNotConfigured422,
        ...selfRateLimited429,
      },
    },
  },
  "/api/sparkyfitness/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger an on-demand SparkyFitness sync",
      description:
        "Runs the SparkyFitness nutrition and water sync: 90 days month by month on the first run or once per 24 hours, and the last 14 days otherwise. Meals write through the shared meal writer and day totals plus water write through the shared day-total writer under source `SPARKYFITNESS`. Behind the opt-in `nutrients` module. No body. Rate-limited 5 requests / 60 s per user.",
      responses: {
        "200": {
          description: "Sync run complete.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                providerSyncOutcome,
                "SparkyFitnessSyncEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        "409": {
          description:
            "SparkyFitness is not connected (`meta.errorCode` = `sparkyfitness.not_connected`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "502": {
          description:
            "The sync failed upstream. The classified failure is recorded on the `sparkyfitness` ledger and nothing was deleted.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The configured SparkyFitness origin is private and not approved in `SPARKYFITNESS_PRIVATE_ORIGINS` (`private_origin_not_approved` or `private_origin_not_grantable`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...selfRateLimited429,
      },
    },
  },
  "/api/sparkyfitness/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's SparkyFitness instance",
      description:
        "Clears the stored URL, API key and full-sync timestamp, and parks the `sparkyfitness` ledger at `disconnected`. Meals and nutrient day totals already imported stay in the record. Works while the `nutrients` module is off, so the key can always be removed. No body. Rate-limited 20 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was cleared.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ disconnected: z.literal(true) }),
                "SparkyFitnessDisconnectEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No SparkyFitness connection to clear (`meta.errorCode` = `sparkyfitness.not_connected`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/whoop/credentials": {
    get: {
      tags: ["Integrations"],
      summary: "Check whether WHOOP BYO-key credentials are stored",
      description:
        "Presence only. There is no read path for the stored client id or secret — the response carries a single boolean. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credential presence.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                whoopCredentialsStatusResponse,
                "WhoopCredentialsStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Integrations"],
      summary: "Store the caller's WHOOP BYO-key credentials",
      description:
        "Replaces both values; there is no partial update. Both are encrypted at rest and never read back. Body capped at 64 KiB. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: whoopCredentialsRequest },
        },
      },
      responses: {
        "200": {
          description: "Credentials stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ updated: z.literal(true) }),
                "WhoopCredentialsUpdateEnvelope",
              ),
            },
          },
        },
        "400": {
          description: "Body is not parseable JSON.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 64 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "Content-Type is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
    delete: {
      tags: ["Integrations"],
      summary: "Delete the caller's WHOOP credentials and connection",
      description:
        "Deletes the connection row (with its encrypted OAuth tokens), clears both credential columns, audits the teardown and parks the `whoop` ledger at `disconnected`. Idempotent: a missing connection row is a benign no-op, so a repeat call still answers 200. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credentials and connection removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.literal(true) }),
                "WhoopCredentialsDeleteEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/whoop/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's WHOOP connection status",
      description:
        "Reports the BYO-key configuration marker plus the connection row's last sync, token expiry, granted scope and backfill progress. Read-only — token refresh happens lazily on the sync path, not here. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(whoopStatusResponse, "WhoopStatusEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/whoop/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's WHOOP account",
      description:
        "Deletes the connection row, audits the teardown and parks the `whoop` ledger at `disconnected`. There is no per-user unsubscribe to make — WHOOP webhook subscriptions are registered once per developer app, unlike Withings which subscribes per category. The BYO-key credentials are deliberately LEFT IN PLACE so a reconnect does not force the user to re-paste them; use the credentials DELETE to remove those too. No body. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(disconnectedAck, "WhoopDisconnectEnvelope"),
            },
          },
        },
        "404": {
          description:
            "No WHOOP connection to remove. NOT an idempotent no-op: a second disconnect answers 404 rather than 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/withings/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's Withings connection status",
      description:
        "Reports the per-user credential marker plus the connection row's last sync, token expiry and granted scope. Not side-effect free: a token within 60 s of expiry is refreshed and the new pair re-persisted before the response is built, so the reported `tokenExpiresAt` may be newer than the stored one was at request time, and a permanently revoked grant parks the ledger at `error_reauth` during this read. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                withingsStatusResponse,
                "WithingsStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/withings/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's Withings account",
      description:
        "Best-effort unsubscribes every webhook category, deletes the connection row, audits the teardown and parks the `withings` ledger at `disconnected`. A failing unsubscribe (expired token, category never subscribed) does not stop the teardown. Measurements already ingested are left in place. No body. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ disconnected: z.literal(true) }),
                "WithingsDisconnectEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No Withings connection to remove. Note that this is NOT an idempotent no-op: a second disconnect answers 404 rather than 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/withings/credentials": {
    get: {
      tags: ["Integrations"],
      summary: "Check whether Withings BYO-key credentials are stored",
      description: "Presence only. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credential presence.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                credentialsPresenceResponse,
                "WithingsCredentialsStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Integrations"],
      summary: "Store the caller's Withings BYO-key credentials",
      description:
        "Replaces both values; there is no partial update. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: withingsCredentialsRequest },
        },
      },
      responses: {
        "200": {
          description: "Credentials stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                updatedAck,
                "WithingsCredentialsUpdateEnvelope",
              ),
            },
          },
        },
        ...jsonBody64k,
        ...stdResponses,
        ...credentialsRejected422,
      },
    },
    delete: {
      tags: ["Integrations"],
      summary: "Delete the caller's Withings credentials and connection",
      description:
        "Cancels the notifications at Withings, deletes the connection row (with its encrypted OAuth tokens), clears both credential columns, audits the teardown and parks the `withings` ledger at `disconnected`. Idempotent — a missing connection row is a benign no-op, so a repeat call still answers 200. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credentials and connection removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                deletedAck,
                "WithingsCredentialsDeleteEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/withings/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger a Withings sync",
      description:
        "Incremental by default; `{ fullSync: true }` walks full history. Two limiters apply, matching the Google Health sibling: 5 requests / 60 s for any run, and additionally 1 per hour for a full one. Auth via cookie or Bearer.",
      requestBody: {
        required: false,
        content: { "application/json": { schema: syncTriggerRequest } },
      },
      responses: {
        "200": {
          description: "Sync run complete.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                syncTriggerOutcome,
                "WithingsSyncTriggerEnvelope",
              ),
            },
          },
        },
        "400": {
          description:
            "Body is not parseable JSON. An ABSENT body is not this case — omit the body entirely for an incremental run.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 64 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The body was present and failed the schema — `fullSync` was not a boolean. Nothing was synced. Note that this is a behaviour change: such a body used to be read as `fullSync: false` and answered 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "Either limiter tripped: more than 5 syncs in 60 s, or a second full sync within the hour. `meta.errorCode` = `rate_limited_self` for both; the message distinguishes them.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/whoop/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger a WHOOP sync",
      description:
        "Incremental by default; `{ fullSync: true }` walks full history across the four WHOOP resources. Two limiters apply, matching the Google Health sibling: 5 requests / 60 s for any run, and additionally 1 per hour for a full one. Auth via cookie or Bearer.",
      requestBody: {
        required: false,
        content: { "application/json": { schema: syncTriggerRequest } },
      },
      responses: {
        "200": {
          description: "Sync run complete.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                syncTriggerOutcome,
                "WhoopSyncTriggerEnvelope",
              ),
            },
          },
        },
        "400": {
          description:
            "Body is not parseable JSON. An ABSENT body is not this case — omit the body entirely for an incremental run.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 64 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The body was present and failed the schema — `fullSync` was not a boolean. Nothing was synced. Note that this is a behaviour change: such a body used to be read as `fullSync: false` and answered 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "Either limiter tripped: more than 5 syncs in 60 s, or a second full sync within the hour. `meta.errorCode` = `rate_limited_self` for both; the message distinguishes them.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/whoop/connect/ticket": {
    post: {
      tags: ["Integrations"],
      summary: "Mint a one-time WHOOP connect ticket",
      description:
        "Bearer-capable by design: a native client with no browser session mints a ticket here, then opens `GET /api/whoop/connect?ticket=<opaque>` in an in-app web session to run the WHOOP OAuth handshake. THE RESPONSE CARRIES THE RAW TICKET — only its hash is stored, so it cannot be retrieved again; it is short-lived and single-use. No body. Rate-limited 10 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description:
            "Ticket minted. The `ticket` field is the only copy of the credential.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  ticket: z
                    .string()
                    .describe(
                      "Opaque one-time connect ticket, returned exactly once. Treat as a secret: pass it only as the `ticket` query parameter of the connect URL, and never log it.",
                    ),
                }),
                "WhoopConnectTicketEnvelope",
              ),
            },
          },
        },
        "400": {
          description:
            "No WHOOP client id and secret are stored for this user, so a ticket could not complete the handshake. Store the credentials first. Note that this is 400, not the 422 the probe endpoints answer for the same condition.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "429": {
          description: "More than 10 ticket mints in 60 s from this user.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/google-health/credentials": {
    get: {
      tags: ["Integrations"],
      summary: "Check whether Google Health BYO-key credentials are stored",
      description: "Presence only. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credential presence.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                credentialsPresenceResponse,
                "GoogleHealthCredentialsStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Integrations"],
      summary: "Store the caller's Google Health BYO-key credentials",
      description:
        "Replaces both values; there is no partial update. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: googleHealthCredentialsRequest },
        },
      },
      responses: {
        "200": {
          description: "Credentials stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                updatedAck,
                "GoogleHealthCredentialsUpdateEnvelope",
              ),
            },
          },
        },
        ...jsonBody64k,
        ...stdResponses,
        ...credentialsRejected422,
      },
    },
    delete: {
      tags: ["Integrations"],
      summary: "Delete the caller's Google Health credentials and connection",
      description:
        "Deletes the connection row, clears both credential columns, audits the teardown and parks the `google-health` ledger at `disconnected`. Idempotent — a missing connection row is a benign no-op, so a repeat call still answers 200. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credentials and connection removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                deletedAck,
                "GoogleHealthCredentialsDeleteEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/google-health/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's Google Health connection status",
      description:
        "Reports the BYO-key marker plus the connection row's last sync, token expiry, granted scope, backfill progress and the `needsReauth` soft-disconnect flag. Pure read — no refresh, no ledger write. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                googleHealthStatusResponse,
                "GoogleHealthStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/google-health/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's Google Health account",
      description:
        "Deletes the connection row, audits the teardown and parks the `google-health` ledger at `disconnected`. Deleting the encrypted token pair is the effective revocation; there is no subscription to tear down. The BYO-key credentials are deliberately LEFT IN PLACE. No body. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                disconnectedAck,
                "GoogleHealthDisconnectEnvelope",
              ),
            },
          },
        },
        "404": {
          description:
            "No Google Health connection to remove. NOT an idempotent no-op: a second disconnect answers 404 rather than 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/google-health/sync": {
    post: {
      tags: ["Integrations"],
      summary: "Trigger a Google Health sync",
      description:
        'Incremental by default; `{ fullSync: true }` walks full history across every data type, each capped at 1000 pages. Two limiters apply: 5 requests / 60 s for any run, and additionally 1 per hour for a full one. Unlike every sibling sync, this one can answer 502: a run that failed AND wrote nothing is an error, while a run that failed after writing some resources is a 200 with `outcome: "partial"` — the honest half of the result is not thrown away. Auth via cookie or Bearer.',
      requestBody: {
        required: false,
        content: { "application/json": { schema: syncTriggerRequest } },
      },
      responses: {
        "200": {
          description:
            "Sync run complete, wholly or partly. Carries the per-collection breakdown.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                googleHealthSyncOutcome,
                "GoogleHealthSyncTriggerEnvelope",
              ),
            },
          },
        },
        "413": {
          description: "Body exceeds 64 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "400": {
          description:
            "Body is not parseable JSON. An ABSENT body is not this case — omit the body entirely for an incremental run.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "502": {
          description:
            "The run failed and wrote nothing. A run that wrote something before failing answers 200 instead.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "Another sync of this account is already running (the history backfill after a reconnect, or the hourly poll), so none was started. `meta.errorCode` = `sync_in_progress`. `GET /api/google-health/sync/status` reports the running one.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "The body was present and failed the schema — `fullSync` was not a boolean. Nothing was synced. Note that this is a behaviour change: such a body used to be read as `fullSync: false` and answered 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "Either limiter tripped: more than 5 syncs in 60 s, or a second full sync within the hour. `meta.errorCode` = `rate_limited_self`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/oura/credentials": {
    get: {
      tags: ["Integrations"],
      summary: "Check whether Oura BYO-key credentials are stored",
      description:
        "Presence only. `false` is not a misconfiguration: with no BYO pair the integration falls back to the operator's shared env app. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credential presence.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                credentialsPresenceResponse,
                "OuraCredentialsStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Integrations"],
      summary: "Store the caller's Oura BYO-key credentials",
      description:
        "Replaces both values; there is no partial update. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: ouraCredentialsRequest } },
      },
      responses: {
        "200": {
          description: "Credentials stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(updatedAck, "OuraCredentialsUpdateEnvelope"),
            },
          },
        },
        ...jsonBody64k,
        ...stdResponses,
        ...credentialsRejected422,
      },
    },
    delete: {
      tags: ["Integrations"],
      summary: "Delete the caller's Oura credentials and connection",
      description:
        "Clears the stored access and refresh tokens as well as the BYO pair — a token minted against a deleted app is orphaned, so the grant goes with the keys. Always answers 200, and always audits the teardown and parks the `oura` ledger at `disconnected`, whether or not a token was present. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credentials and any connection removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(deletedAck, "OuraCredentialsDeleteEnvelope"),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/oura/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's Oura connection status",
      description:
        "Reports whether usable credentials resolve at all, whether the user brought their own, and the ledger snapshot plus liveness verdict when a token is stored. Tokens and the client secret are never returned. Pure read. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                oauthProviderStatusResponse,
                "OuraStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/oura/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's Oura account",
      description:
        "Clears the stored access and refresh tokens, audits the teardown and parks the `oura` ledger at `disconnected`. The BYO-key credentials are left in place. Imported readings stay; a reconnect resumes sync. No body. Rate-limited 20 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was cleared.",
          content: {
            "application/json": {
              schema: dataEnvelope(disconnectedAck, "OuraDisconnectEnvelope"),
            },
          },
        },
        "404": {
          description:
            "No Oura token stored. NOT an idempotent no-op: a second disconnect answers 404 rather than 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/oura/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the caller's Oura grant",
      description:
        "Fetches the personal-info record, the cheapest authenticated Oura call, to confirm the stored grant still works. No body, nothing written. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The probe reached Oura.",
          content: {
            "application/json": {
              schema: dataEnvelope(providerProbeResponse, "OuraTestEnvelope"),
            },
          },
        },
        ...probeFailure502,
        ...stdResponses,
        ...probeNotConfigured422,
        ...selfRateLimited429,
      },
    },
  },
  "/api/polar/credentials": {
    get: {
      tags: ["Integrations"],
      summary: "Check whether Polar BYO-key credentials are stored",
      description:
        "Presence only. `false` is not a misconfiguration: with no BYO pair the integration falls back to the operator's shared env app. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credential presence.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                credentialsPresenceResponse,
                "PolarCredentialsStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Integrations"],
      summary: "Store the caller's Polar BYO-key credentials",
      description:
        "Replaces both values; there is no partial update. Audits the write — the only credentials PUT in this group that does. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: polarCredentialsRequest } },
      },
      responses: {
        "200": {
          description: "Credentials stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                updatedAck,
                "PolarCredentialsUpdateEnvelope",
              ),
            },
          },
        },
        ...jsonBody64k,
        ...stdResponses,
        ...credentialsRejected422,
      },
    },
    delete: {
      tags: ["Integrations"],
      summary: "Delete the caller's Polar credentials and connection",
      description:
        "Clears the stored access token and member id as well as the BYO pair — a token minted under a deleted AccessLink app is orphaned, so the grant goes with the keys. Always answers 200, and always audits the teardown and parks the `polar` ledger at `disconnected`, whether or not a token was present. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credentials and any connection removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                deletedAck,
                "PolarCredentialsDeleteEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/polar/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's Polar connection status",
      description:
        "Reports whether usable credentials resolve at all, whether the user brought their own, and the ledger snapshot plus liveness verdict when a token is stored. The access token, member id and client secret are never returned. Pure read. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                oauthProviderStatusResponse,
                "PolarStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/polar/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's Polar account",
      description:
        "Clears the stored token and member id, audits the teardown and parks the `polar` ledger at `disconnected`. The BYO-key credentials are left in place. Imported readings stay. No body. Rate-limited 20 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was cleared.",
          content: {
            "application/json": {
              schema: dataEnvelope(disconnectedAck, "PolarDisconnectEnvelope"),
            },
          },
        },
        "404": {
          description:
            "No Polar token stored. NOT an idempotent no-op: a second disconnect answers 404 rather than 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/polar/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the caller's Polar grant",
      description:
        "Fetches the registered AccessLink user record, the cheapest authenticated Polar call, to confirm the stored grant still works. No body, nothing written. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The probe reached Polar.",
          content: {
            "application/json": {
              schema: dataEnvelope(providerProbeResponse, "PolarTestEnvelope"),
            },
          },
        },
        ...probeFailure502,
        ...stdResponses,
        ...probeNotConfigured422,
        ...selfRateLimited429,
      },
    },
  },
  "/api/strava/credentials": {
    get: {
      tags: ["Integrations"],
      summary: "Check whether Strava BYO-key credentials are stored",
      description:
        "Presence only. `false` is not a misconfiguration: with no BYO pair the integration falls back to the operator's shared env app. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credential presence.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                credentialsPresenceResponse,
                "StravaCredentialsStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    put: {
      tags: ["Integrations"],
      summary: "Store the caller's Strava BYO-key credentials",
      description:
        "Replaces both values; there is no partial update. Auth via cookie or Bearer.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: stravaCredentialsRequest } },
      },
      responses: {
        "200": {
          description: "Credentials stored.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                updatedAck,
                "StravaCredentialsUpdateEnvelope",
              ),
            },
          },
        },
        ...jsonBody64k,
        ...stdResponses,
        ...credentialsRejected422,
      },
    },
    delete: {
      tags: ["Integrations"],
      summary: "Delete the caller's Strava credentials and connection",
      description:
        "Clears the stored access token, refresh token and athlete id as well as the BYO pair. Always answers 200, and always audits the teardown and parks the `strava` ledger at `disconnected`, whether or not a token was present. Strava is told first, as with `POST /api/strava/disconnect`, so HealthLog's authorisation ends there too; a refusal by Strava does not stop the deletion. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Credentials and any connection removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                deletedAck,
                "StravaCredentialsDeleteEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/strava/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read the caller's Strava connection status",
      description:
        "Reports whether usable credentials resolve at all, whether the user brought their own, and the ledger snapshot plus liveness verdict when a token is stored. Tokens and the client secret are never returned. Pure read. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Connection status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                oauthProviderStatusResponse,
                "StravaStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/strava/disconnect": {
    post: {
      tags: ["Integrations"],
      summary: "Disconnect the caller's Strava account",
      description:
        "Best-effort deauthorizes at Strava, then clears the stored tokens and athlete id, audits the teardown and parks the `strava` ledger at `disconnected`. A Strava-side outage does not block the local teardown, so a 200 here does not prove the app was deauthorised upstream. Imported workouts stay. No body. Rate-limited 20 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The connection was cleared locally.",
          content: {
            "application/json": {
              schema: dataEnvelope(disconnectedAck, "StravaDisconnectEnvelope"),
            },
          },
        },
        "404": {
          description:
            "No Strava connection. NOT an idempotent no-op: a second disconnect answers 404 rather than 200.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/strava/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the caller's Strava grant",
      description:
        "Fetches the authenticated athlete, the cheapest authenticated Strava call, to confirm the stored grant still works. No body, nothing written. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The probe reached Strava.",
          content: {
            "application/json": {
              schema: dataEnvelope(providerProbeResponse, "StravaTestEnvelope"),
            },
          },
        },
        ...probeFailure502,
        ...stdResponses,
        ...probeNotConfigured422,
        ...selfRateLimited429,
      },
    },
  },
  "/api/integrations/overview": {
    get: {
      tags: ["Integrations"],
      summary: "Read one status row per integration",
      description:
        "The rows of the integrations list: every data source and delivery channel with whether it is set up, the one status word (`active`, `error`, `off`), its reason code and when it last worked, plus whether the server can offer it. Sources take their status from the shared connection health (`ok` and `limited` are active, `degraded` and `action_required` an error), channels from the dispatcher's reliability fields. Pure read. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "All rows, sources first.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                integrationOverview,
                "IntegrationOverviewResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/integrations/status": {
    get: {
      tags: ["Integrations"],
      summary: "Read every integration's status in one call",
      description:
        "The consolidated envelope behind the integrations settings surface: all eleven providers, always, in a fixed order, each with the ledger core, the server-resolved liveness verdict and its own extras. Prefer this over a round-trip per provider. Pure read. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "All eleven provider entries plus the alert threshold.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                integrationStatusEnvelope,
                "IntegrationStatusEnvelopeResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/fitbit/status": {
    get: {
      tags: ["Integrations"],
      summary: "The removed Fitbit integration, reported as not connected",
      deprecated: true,
      description:
        "Google turned the Fitbit Web API off on 2026-10-30 and the Fitbit integration was removed in v1.48.0. This status stays for app builds that read it on every open of their integrations screen: it always answers `connected: false`, `configured: false` and `retired: true`, in the shape it had before. The integration's other routes answer 410 `route.retired`. It will be removed once no supported app build reads it. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Always not connected.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  connected: z.literal(false),
                  configured: z.literal(false),
                  retired: z.literal(true),
                }),
                "FitbitRetiredStatusEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/integrations/fitbit-removal-notice/dismiss": {
    post: {
      tags: ["Integrations"],
      summary: "Dismiss the note that the Fitbit integration is gone",
      description:
        "Hides the note an account that held a Fitbit connection sees on the integrations surface after the integration was removed (`fitbitRemovalNotice` on `GET /api/integrations/status`). Auth via cookie or Bearer, takes no body, idempotent: dismissing twice, or with no note to dismiss, is a success.",
      responses: {
        "200": {
          description: "Note dismissed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ dismissed: z.literal(true) }),
                "FitbitRemovalNoticeDismissEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/integrations/google-health/resume": {
    post: {
      tags: ["Integrations"],
      summary: "Clear a parked Google Health integration",
      description:
        "Identical contract to the WHOOP / Withings resume endpoints — same body (none), same response, same limiter. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Park cleared, or nothing to clear.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                resumeResponse,
                "GoogleHealthResumeEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...selfRateLimited429,
      },
    },
  },
  "/api/integrations/google-health/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the caller's Google Health connection",
      description:
        'Two endpoints in one, selected by the body. With no body (or any body other than the one below) it behaves like its WHOOP / Withings siblings: fetch the profile endpoint and answer `{ ok, lastSyncedAt, latencyMs }`. With `{ "probe": "structure" }` it instead walks one page or window per Google Health data type and answers a per-type diagnostic map — a completely different response shape under the same status code, so a client MUST branch on what it sent. The structure map reduces every leaf to its type name and never carries a value, a timestamp or an identifier, so the output is safe to paste into a public support thread. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.',
      requestBody: {
        required: false,
        content: {
          "application/json": {
            schema: z
              .object({
                probe: z
                  .literal("structure")
                  .optional()
                  .describe(
                    'Send `"structure"` for the per-data-type diagnostic. Anything else, including a malformed body, runs the plain connection check — the body is not validated and a typo is silently ignored rather than refused.',
                  ),
              })
              .meta({ id: "GoogleHealthTestRequest" }),
          },
        },
      },
      responses: {
        "200": {
          description:
            "Either the plain probe result or the structure map, depending on the body sent.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.union([
                  integrationProbeResponse,
                  z
                    .object({
                      probe: z.literal("structure"),
                      probedAt: isoDateTime(),
                      types: z
                        .record(z.string(), z.unknown())
                        .describe(
                          "One entry per Google Health data type. A successful entry carries `{ ok: true, count, structure }` plus, where the client learned it, `requestShape` (which documented request form Google accepted) and `envelopeKeys` (raw first-page key names, present only when the parse yielded zero points — the one signal separating 'nothing returned' from 'returned under a key this reader does not know'). A failed entry carries `{ ok: false, httpStatus, classification, detail }`. `structure` is the first data point with every leaf replaced by its type name.",
                        ),
                    })
                    .meta({ id: "GoogleHealthStructureProbeResponse" }),
                ]),
                "GoogleHealthIntegrationTestEnvelope",
              ),
            },
          },
        },
        "413": {
          description: "Body exceeds 64 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...probeFailure502,
        ...stdResponses,
        ...probeNotConfigured422,
        ...selfRateLimited429,
      },
    },
  },
  "/api/integrations/whoop/resume": {
    post: {
      tags: ["Integrations"],
      summary: "Clear a parked WHOOP integration",
      description:
        "Identical contract to the Google Health / Withings resume endpoints — same body (none), same response, same limiter. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Park cleared, or nothing to clear.",
          content: {
            "application/json": {
              schema: dataEnvelope(resumeResponse, "WhoopResumeEnvelope"),
            },
          },
        },
        ...stdResponses,
        ...selfRateLimited429,
      },
    },
  },
  "/api/integrations/whoop/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the caller's WHOOP connection",
      description:
        "Resolves a valid access token (refreshing if needed) and fetches the basic-profile endpoint. Returns the connection's `lastSyncedAt` alongside the probe result. No body. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The probe reached WHOOP.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                integrationProbeResponse,
                "WhoopIntegrationTestEnvelope",
              ),
            },
          },
        },
        ...probeFailure502,
        ...stdResponses,
        ...probeNotConfigured422,
        ...selfRateLimited429,
      },
    },
  },
  "/api/integrations/withings/resume": {
    post: {
      tags: ["Integrations"],
      summary: "Clear a parked Withings integration",
      description:
        "Identical contract to the Google Health / WHOOP resume endpoints — same body (none), same response, same limiter. For Withings the park is typically reached through a run of contract-mismatch errors rather than an expired grant. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "Park cleared, or nothing to clear.",
          content: {
            "application/json": {
              schema: dataEnvelope(resumeResponse, "WithingsResumeEnvelope"),
            },
          },
        },
        ...stdResponses,
        ...selfRateLimited429,
      },
    },
  },
  "/api/integrations/withings/test": {
    post: {
      tags: ["Integrations"],
      summary: "Probe the caller's Withings connection",
      description:
        "Resolves a valid access token and asks for one recent measure. Withings signals API-level failure with HTTP 200 and a status code in the JSON body, so this probe inspects the body as well as the status — a 200 from Withings can still be a `credentials_rejected` 502 from here. No body. Rate-limited 5 requests / 60 s per user. Auth via cookie or Bearer.",
      responses: {
        "200": {
          description: "The probe reached Withings and the body reported OK.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                integrationProbeResponse,
                "WithingsIntegrationTestEnvelope",
              ),
            },
          },
        },
        ...stdResponses,
        ...probeNotConfigured422,
        ...selfRateLimited429,
        "502": {
          description:
            "The probe did not complete. The shared codes apply (`credentials_rejected`, `rate_limited`, `upstream_error`, `timeout`, `connection_failed`) and this path adds one of its own: `upstream_invalid_json`, when Withings answered 200 with a body that would not parse. Withings' in-body status codes are mapped onto the same shared set, so a body-level rejection is indistinguishable from an HTTP-level one by errorCode alone.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
};
