/**
 * OpenAPI route table — admin invites + notification diagnostics.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`.
 * Schemas come from `src/lib/validations/*` where shared with the
 * runtime request parsing, so the wire contract stays single-source.
 */
import { z } from "zod/v4";
import type { ZodOpenApiObject } from "zod-openapi";
import { inviteCreateSchema } from "@/lib/validations/invite";
import { adminReminderCheckSchema } from "@/lib/validations/notifications";
import { dataEnvelope, errorEnvelope, stdResponses } from "./shared";
import { isoDateTime } from "@/lib/validations/datetime";

// v1.4.48 — admin diagnostic endpoint for the notification
// subsystem. Mirrors the runtime types in
// `src/app/api/admin/notifications/diagnostic/route.ts`: APNs tokens
// are surfaced only as 8-char hex prefix + suffix (never the full
// token), per-channel `enabled` + `configPresent` booleans, and a
// `recentPushAttempts` array reserved for the v1.4.48+ follow-up that
// adds the dedicated PushAttempt table (currently always `[]` so the
// shape stays stable for iOS consumers).
const adminDiagnosticDevice = z
  .object({
    id: z.string(),
    platform: z.string(),
    hasApnsToken: z.boolean(),
    apnsTokenPrefix: z.string().nullable(),
    apnsTokenSuffix: z.string().nullable(),
    apnsEnvironment: z.string().nullable(),
    lastSeenAt: isoDateTime(),
    relayState: z
      .string()
      .describe(
        "v1.49.0 — `none` | `bound` | `rebind_needed` | `conflict`, as `push.device.relayState` reads it (a `conflict` older than 30 minutes reads `rebind_needed`).",
      ),
    relayBoundAt: isoDateTime()
      .nullable()
      .describe("v1.49.0 — when the relay last confirmed the binding."),
    liveActivityStartedAt: isoDateTime()
      .nullable()
      .describe(
        "v1.49.0 — when the relay accepted the server's last Live Activity start on the device; null while a start is in flight or after one the relay refused.",
      ),
    envelopesReportedAt: isoDateTime()
      .nullable()
      .describe(
        "v1.49.0 — when the device last reported which sealed pushes it opened (`GET /api/sync/state`).",
      ),
    liveActivityStart: z
      .enum([
        "ready",
        "switch_off",
        "not_bound",
        "no_consent",
        "device_idle",
        "binding_provisional",
        "relay_consent_missing",
        "no_start_token",
      ])
      .nullable()
      .describe(
        "v1.50.0 — whether the server can start a medication Live Activity on this device over the relay. Null when the question does not arise: no medication of the account has Live Activity on, or the device is no iPhone. Otherwise the first thing in the way, by the same rule the start follows: `switch_off` (the operator's `PUSH_RELAY_LIVE_ACTIVITY` is off), `not_bound` (the relay does not reach the device: this server is not registered with it, or the device is not bound with its relay consent and binding key), `no_consent` (the device has not given its Live Activity consent), `device_idle` (the device was not seen for 14 days, so it gets no start), `binding_provisional` (the relay has not accepted a push for the device's binding yet and refuses every Live Activity push until it has; the server sends the activating push instead), `relay_consent_missing` (the device gave its Live Activity consent, but the relay is not known to hold it for the current binding: the binding is new to the relay, has a new key or was reported lost, or the relay refused a start for want of it; no start or update goes until the device signs it again), `no_start_token` (no push-to-start token the relay still takes); `ready` when none is.",
      ),
  })
  .meta({
    id: "AdminDiagnosticDevice",
    description:
      "Per-device APNs registration snapshot. The APNs token is masked to its 8-char hex prefix + 8-char suffix so an operator can correlate with iOS-side logs without disclosing the delivery target.",
  });

const adminDiagnosticChannel = z
  .object({
    type: z.string(),
    enabled: z.boolean(),
    configPresent: z.boolean(),
  })
  .meta({
    id: "AdminDiagnosticChannel",
    description:
      "Per-channel state. `configPresent` is true when the channel's encrypted-JSON config blob carries the field the corresponding sender will read (chatId+botToken for TELEGRAM, topic for NTFY); WEB_PUSH/APNS rely on sibling tables so the row's existence is the signal.",
  });

const adminDiagnosticPushAttempt = z
  .object({
    eventType: z.string(),
    channel: z.string(),
    result: z.string(),
    reason: z.string().nullable(),
    at: isoDateTime(),
  })
  .meta({
    id: "AdminDiagnosticPushAttempt",
    description:
      "Single push delivery attempt. Reserved for the v1.4.48+ follow-up that adds the dedicated PushAttempt table — currently always returned as an empty array so the response shape stays stable for iOS consumers.",
  });

const adminDiagnosticData = z
  .object({
    devices: z.array(adminDiagnosticDevice),
    notificationChannels: z.array(adminDiagnosticChannel),
    recentPushAttempts: z.array(adminDiagnosticPushAttempt),
  })
  .meta({
    id: "AdminDiagnosticData",
    description:
      "Admin notification diagnostic snapshot for the calling user — what the dispatcher would see when targeting this account. Surfaces device tokens (masked), channel state, and recent push attempts so an operator can debug an iOS / Web Push / Telegram / ntfy issue without DB shell access.",
  });

export const adminInvitePaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/admin/invites": {
    get: {
      tags: ["Admin"],
      summary: "List registration invites",
      description:
        "v1.16.0 — every invite with creator / consumer usernames, use counters, soft-revocation timestamp, and the full per-signup redemption ledger (`redemptions`; `consumer` only carries the LAST account on a multi-use invite). Metadata only — the raw token is never derivable from this endpoint (only its HMAC hash is persisted). Admin session cookie required; Bearer tokens cannot reach admin endpoints.",
      responses: {
        "200": {
          description: "All invites, newest first.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.array(
                  z.object({
                    id: z.string(),
                    createdAt: isoDateTime(),
                    expiresAt: isoDateTime(),
                    usedAt: isoDateTime().nullable(),
                    revokedAt: isoDateTime().nullable(),
                    uses: z.number().int(),
                    maxUses: z.number().int(),
                    creator: z
                      .object({ id: z.string(), username: z.string() })
                      .nullable(),
                    consumer: z
                      .object({ id: z.string(), username: z.string() })
                      .nullable(),
                    redemptions: z.array(
                      z.object({
                        id: z.string(),
                        redeemedAt: isoDateTime(),
                        user: z
                          .object({
                            id: z.string(),
                            username: z.string(),
                            email: z.string().nullable(),
                          })
                          .nullable(),
                      }),
                    ),
                  }),
                ),
                "AdminInviteList",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      tags: ["Admin"],
      summary: "Mint a registration invite",
      description:
        "v1.15.20 — creates an invite that admits a signup even while open registration is disabled. The raw `hlv_<64hex>` token and the composed registration URL appear EXACTLY ONCE in this response; only the keyed hash is persisted. Lifetime is capped at 30 days; `maxUses` makes multi-use invites possible (consumption is an atomic guarded increment). Admin session cookie required.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: inviteCreateSchema } },
      },
      responses: {
        "201": {
          description: "The minted invite, including the one-time raw token.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  id: z.string(),
                  createdAt: isoDateTime(),
                  expiresAt: isoDateTime(),
                  uses: z.number().int(),
                  maxUses: z.number().int(),
                  token: z
                    .string()
                    .describe(
                      "Raw invite token (`hlv_<64hex>`). Shown exactly once — never persisted in plaintext.",
                    ),
                  url: z
                    .string()
                    .describe(
                      "Composed invite universal-link (`/invite/<hlv_token>`). On iOS it opens the app onto onboarding registration; in a browser it redirects to `/auth/register?invite=…`.",
                    ),
                }),
                "AdminInviteCreated",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/admin/invites/{id}": {
    delete: {
      tags: ["Admin"],
      requestParams: { path: z.object({ id: z.string() }) },
      summary: "Revoke a registration invite",
      description:
        "v1.16.0 — soft-revokes the invite (`revokedAt`): the row keeps its redemption history visible in the admin table while the consume path refuses the link like an expired one. Idempotent: an unknown or already-revoked id returns `{ revoked: false }` instead of 404. Admin session cookie required.",
      responses: {
        "200": {
          description:
            "The invite was revoked (`revoked: true`) or nothing matched (`revoked: false`).",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ revoked: z.boolean() }),
                "AdminInviteRevoked",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
};

const adminReminderSchedule = z
  .object({
    window: z.string(),
    days: z.string(),
    status: z.enum(["open", "late", "threshold", "missed", "skipped"]),
    label: z.string(),
    minutesPastEnd: z.number().int().nullable(),
    notificationSent: z.boolean(),
  })
  .meta({
    id: "AdminReminderScheduleStatus",
    description:
      "One dose window as the sweep classified it against the OWNING account's wall clock, and whether this run dispatched for it. `notificationSent` is false for a window that is still open, for a day the schedule does not cover, and for a slot that already has an intake event today.",
  });

const adminReminderMedication = z
  .object({
    name: z.string(),
    dose: z.string(),
    user: z.string(),
    timezone: z.string(),
    localTime: z.string(),
    dayOfWeek: z.string(),
    notificationsEnabled: z.boolean(),
    schedules: z.array(adminReminderSchedule),
    eventsToday: z.number().int(),
  })
  .meta({
    id: "AdminReminderMedication",
    description:
      "One active medication the sweep walked, with the account it belongs to and that account's local clock — the sweep classifies every window against the owner's timezone, never the operator's.",
  });

const adminReminderCheckResult = z
  .object({
    timestamp: isoDateTime(),
    missedThresholdMinutes: z.number().int(),
    scoped: z
      .boolean()
      .describe(
        "True when the request named a `userId` and the sweep therefore walked one account only.",
      ),
    medications: z.array(adminReminderMedication),
    notificationsSent: z.number().int(),
    message: z.string(),
  })
  .meta({
    id: "AdminReminderCheckResult",
    description:
      "What the sweep found and what it sent. `notificationsSent` counts DISPATCHES, not deliveries — each one enters the channel cascade and the per-channel verdict lands in the `push_attempts` ledger the notification diagnostic surfaces.",
  });

// v1.42 — operator-triggered maintenance of the measurements table.
const adminMeasurementMaintenanceRequest = z
  .object({
    vacuum: z
      .boolean()
      .default(true)
      .describe("Run `VACUUM (ANALYZE)` on `measurements`."),
    reindex: z
      .boolean()
      .default(true)
      .describe(
        "Rebuild every index of `measurements` with `REINDEX INDEX CONCURRENTLY`, largest first, one at a time.",
      ),
  })
  .strict()
  .meta({ id: "AdminMeasurementMaintenanceRequest" });

const adminMeasurementMaintenanceResult = z
  .object({
    enqueued: z
      .boolean()
      .describe(
        "False when a maintenance run is already queued or running; nothing new was queued.",
      ),
  })
  .meta({ id: "AdminMeasurementMaintenanceResult" });

const adminMeasurementMaintenanceStatus = z
  .object({
    available: z
      .boolean()
      .describe(
        "False when there is no background queue to ask (a web-only deployment); nothing can be started then.",
      ),
    purgePending: z
      .boolean()
      .describe(
        "The compaction-tombstone purge is queued or running. A run started now finishes at once with `refused_purge_running`.",
      ),
    run: z
      .object({
        state: z.enum(["queued", "running", "completed", "failed"]),
        requestedAt: isoDateTime({ offset: false }),
        startedAt: isoDateTime({ offset: false }).nullable(),
        finishedAt: isoDateTime({ offset: false }).nullable(),
        outcome: z
          .enum(["completed", "refused_purge_running", "already_running"])
          .nullable()
          .describe(
            "How a `completed` run ended: `completed` did the work, the two refusals finished without touching the table. Null for any other state.",
          ),
      })
      .nullable()
      .describe(
        "The newest run pg-boss still keeps (terminal rows live seven days), or null when there is none.",
      ),
    sizes: z
      .object({
        tableBytes: z
          .number()
          .int()
          .describe("`measurements` with its indexes and TOAST."),
        indexBytes: z.number().int().describe("Its indexes alone."),
      })
      .nullable(),
  })
  .meta({ id: "AdminMeasurementMaintenanceStatus" });

const adminMigrationStatus = z
  .object({
    shipped: z
      .number()
      .int()
      .nullable()
      .describe("Migrations in this image; null when the folder is absent."),
    applied: z.number().int(),
    pending: z.number().int(),
    pendingNames: z
      .array(z.string())
      .describe("The first 20 pending migrations, in apply order."),
    failedNames: z
      .array(z.string())
      .describe("Migrations that started and did not finish (first 20)."),
    lastApplied: z.object({ name: z.string(), at: z.string() }).nullable(),
  })
  .meta({ id: "AdminMigrationStatus" });

export const adminDiagnosticPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/admin/migrations": {
    get: {
      tags: ["Admin"],
      summary: "Database migrations: applied, pending, failed",
      description:
        "Compares the migrations this image ships (`prisma/migrations`) with the finished rows of `_prisma_migrations`. Read-only. Cookie auth only: `requireAdmin()` refuses every Bearer caller.",
      responses: {
        "200": {
          description: "The status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                adminMigrationStatus,
                "AdminMigrationStatusResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
  },
  "/api/admin/maintenance/measurements": {
    get: {
      tags: ["Admin"],
      summary: "Where measurement table maintenance stands",
      description:
        "The newest maintenance run and its state, whether the compaction-tombstone purge is still at work, and the table's size right now. The admin card polls it while a run is queued or running. Cookie auth only: `requireAdmin()` refuses every Bearer caller.",
      responses: {
        "200": {
          description: "The status.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                adminMeasurementMaintenanceStatus,
                "AdminMeasurementMaintenanceStatusResponse",
              ),
            },
          },
        },
        ...stdResponses,
      },
    },
    post: {
      tags: ["Admin"],
      summary: "Queue measurement table maintenance",
      description:
        "Queues one `VACUUM (ANALYZE)` and `REINDEX INDEX CONCURRENTLY` pass over the `measurements` table, for after a large purge. Runs in the background worker, one statement at a time; pick a quiet window, because a rebuild needs free disk the size of the index it rebuilds. At most one run at a time. Cookie auth only: `requireAdmin()` refuses every Bearer caller. Runbook: `docs/ops/measurement-maintenance.md`.",
      requestBody: {
        required: false,
        content: {
          "application/json": { schema: adminMeasurementMaintenanceRequest },
        },
      },
      responses: {
        "202": {
          description: "Queued, or already queued.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                adminMeasurementMaintenanceResult,
                "AdminMeasurementMaintenanceResponse",
              ),
            },
          },
        },
        "403": {
          description: "Caller is not an admin.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "503": {
          description:
            "No background worker is bound, so nothing would run it.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "400": {
          description: "The body is not parseable JSON. Nothing was queued.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description:
            "The body is larger than the route accepts. Nothing was queued.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/admin/notifications/reminder-check": {
    post: {
      tags: ["Admin"],
      summary: "Run the medication-reminder sweep",
      description:
        "The admin panel's manual reminder sweep: it classifies every active medication's dose windows against the OWNING account's wall clock and dispatches a MEDICATION_REMINDER for each overdue slot that has no intake event today. Cookie auth only — `requireAdmin()` refuses every Bearer caller, wildcard scope included.\n\nScope is the thing to get right. With no body the sweep is INSTANCE-WIDE and dispatches into every account that has an overdue dose and a configured channel; that is the operator button's behaviour and it is deliberate. A caller that means to sweep one account sends `userId` and stops being a second writer for every other one. The selector can only narrow: it feeds the Prisma `where`, never the authorisation.",
      requestBody: {
        required: false,
        content: {
          "application/json": { schema: adminReminderCheckSchema },
        },
      },
      responses: {
        "200": {
          description: "The sweep's findings and how many reminders it sent.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                adminReminderCheckResult,
                "AdminReminderCheckResponse",
              ),
            },
          },
        },
        "403": {
          description: "Caller is not an admin.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/admin/notifications/diagnostic": {
    get: {
      tags: ["Admin"],
      summary: "Admin notification diagnostic snapshot",
      description:
        "Admin-only. Returns what the dispatcher would see when targeting the calling admin's account: registered devices (APNs tokens masked to prefix + suffix), per-channel enabled + configPresent flags, and recent push attempts (currently always `[]` pending the v1.4.48+ PushAttempt table). Cookie auth only — never Bearer.",
      responses: {
        "200": {
          description: "Diagnostic snapshot.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                adminDiagnosticData,
                "AdminDiagnosticResponse",
              ),
            },
          },
        },
        "403": {
          description: "Caller is not an admin.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
};
