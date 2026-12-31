/**
 * Shared body processing + signature verification for the WHOOP webhook
 * endpoint (`POST /api/whoop/webhook/[token]`). Mirrors the Withings
 * `webhook-handler.ts` shape, with one genuine improvement: WHOOP signs the
 * body, so we verify an HMAC-SHA256 signature in addition to the path-segment
 * secret (Withings can't sign, so it only has the path secret).
 *
 * WHOOP webhook contract (API v2, developer.whoop.com/docs/developing/webhooks):
 *   - headers `X-WHOOP-Signature` (base64) + `X-WHOOP-Signature-Timestamp`
 *     (ms epoch);
 *   - signature = `base64(HMAC-SHA256(timestamp + rawBody, client_secret))`,
 *     keyed with the client secret of the WHOOP app the webhook is registered
 *     on. WHOOP has no separate signing key. Every user brings their own app,
 *     so the key is the client secret stored for the user the body names;
 *   - body `{ user_id: number, id: string|number, type: string, trace_id }`
 *     where `type` is e.g. `recovery.updated` / `sleep.updated` /
 *     `workout.updated` (+ the matching `*.deleted`). Creates arrive as
 *     `*.updated`. The payload carries NO resource data — the per-resource
 *     sync job re-fetches by id.
 *
 * Auth layering, in order (every leg short-circuits before any work):
 *   1. per-source rate limit (BEFORE secret verify — DoS floor);
 *   2. path-segment secret `timingSafeStringEqual`;
 *   3. HMAC body signature `timingSafeEqual` over the raw bytes, keyed with
 *      the named user's client secret (`whoopSigningSecretFor`), + a stale
 *      timestamp reject.
 *
 * Always returns 200 (even for an unknown WHOOP user) so WHOOP doesn't queue
 * retries forever for a disconnected account — same contract as Withings.
 */
import { NextRequest, NextResponse } from "next/server";
import { createHmac, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/db";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { markStrainDaysStale } from "@/lib/insights/strain-stale";
import { takeBackReadings } from "@/lib/measurements/relayed-copies";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { getClientIp } from "@/lib/api-response";
import { annotate, getEvent } from "@/lib/logging/context";
import { enqueueWhenBossReady } from "@/lib/jobs/boss-ready";
import { afterProviderWrite } from "@/lib/integrations/sync-kit/after-write";
import type { Prisma } from "@/generated/prisma/client";
import { WHOOP_RECOVERY_FIELD_TAGS } from "./map";
import {
  WHOOP_RECOVERY_SYNC_QUEUE,
  WHOOP_SLEEP_SYNC_QUEUE,
  WHOOP_WORKOUT_SYNC_QUEUE,
} from "@/lib/jobs/integration-poll-queues";
import { ownValue } from "@/lib/own-key";
import { getUserWhoopCredentials } from "./credentials";

/**
 * Maximum age of a webhook timestamp before it is treated as a replay. Five
 * minutes comfortably covers clock skew + delivery latency while bounding the
 * window an attacker has to replay a captured (signed) body.
 */
const WHOOP_SIGNATURE_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * Resource-`type` prefix → pg-boss queue name. The webhook only enqueues a
 * per-user job; the worker re-fetches the resource by id. Cycle has no
 * webhook (poll-only) so it is intentionally absent.
 */
const WHOOP_RESOURCE_QUEUE: Record<string, string> = {
  recovery: WHOOP_RECOVERY_SYNC_QUEUE,
  sleep: WHOOP_SLEEP_SYNC_QUEUE,
  workout: WHOOP_WORKOUT_SYNC_QUEUE,
};

/**
 * Constant-time string comparison. Returns false unless both inputs have the
 * same byte length AND match exactly.
 */
export async function timingSafeStringEqual(
  expected: string,
  received: string,
): Promise<boolean> {
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(received, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Apply the per-source rate limit every WHOOP webhook delivery shares.
 * Returns a `NextResponse` when the request must be rejected, `null` when it
 * should continue. Runs BEFORE secret/signature verification so a flood of
 * forged deliveries can't drive unbounded crypto work.
 */
export async function applyWebhookRateLimit(
  request: NextRequest,
): Promise<NextResponse | null> {
  const ip = getClientIp(request);
  const rl = await checkRateLimit(`whoop-webhook:${ip}`, 60, 60 * 1000);
  if (!rl.allowed) {
    return NextResponse.json(
      { status: "rate_limited" },
      { status: 429, headers: rateLimitHeaders(rl) },
    );
  }
  return null;
}

/**
 * Verify the WHOOP HMAC body signature against the raw request bytes.
 *
 * `secret` is the client secret of the WHOOP app that sent the delivery
 * (`whoopSigningSecretFor`). The base string is
 * `timestamp + rawBody` (timestamp first, per the WHOOP v2 spec). Returns
 * true only when the timestamp is fresh AND the recomputed signature matches
 * the `X-WHOOP-Signature` header byte-for-byte under a constant-time compare.
 */
export function verifyWhoopSignature(args: {
  rawBody: string;
  signature: string | null;
  timestamp: string | null;
  secret: string;
  now?: number;
}): boolean {
  const { rawBody, signature, timestamp, secret } = args;
  if (!signature || !timestamp) return false;

  const ts = Number.parseInt(timestamp, 10);
  if (!Number.isFinite(ts)) return false;
  const now = args.now ?? Date.now();
  if (Math.abs(now - ts) > WHOOP_SIGNATURE_MAX_AGE_MS) return false;

  const expected = createHmac("sha256", secret)
    .update(timestamp + rawBody, "utf8")
    .digest("base64");

  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * The key a delivery for `whoopUserId` is signed with: the client secret of
 * the WHOOP app that user connected through. Null when no connection or no
 * stored credentials match, in which case nothing can be verified and nothing
 * is done.
 */
export async function whoopSigningSecretFor(
  whoopUserId: string,
): Promise<string | null> {
  const connection = await prisma.whoopConnection.findUnique({
    where: { whoopUserId },
    select: { userId: true },
  });
  if (!connection) return null;
  const credentials = await getUserWhoopCredentials(connection.userId);
  return credentials?.clientSecret || null;
}

/**
 * The `externalId` match for the rows a `<resource>.deleted` event removes.
 *
 * Rows are keyed `<resource-id>:<field-tag>`, but the v2 recovery webhook
 * carries the id of the associated SLEEP, and a recovery's rows are keyed off
 * that same sleep id (`<sleep_id>:hrv_rmssd`, ...). The sleep's own rows share
 * the prefix (`<sleep_id>:sleep_eff`, `<sleep_id>:seg:REM`, ...). A prefix
 * match on a recovery deletion therefore took the whole night's sleep with it,
 * and a sleep deletion took the recovery. Recovery names its exact ids; sleep
 * keeps the prefix minus those ids; every other resource keeps the prefix.
 */
export function deletedResourceExternalIdFilter(
  resource: string | undefined,
  resourceId: string,
): Prisma.StringFilter {
  const recoveryIds = WHOOP_RECOVERY_FIELD_TAGS.map(
    (tag) => `${resourceId}:${tag}`,
  );
  if (resource === "recovery") return { in: recoveryIds };
  if (resource === "sleep") {
    return { startsWith: `${resourceId}:`, notIn: recoveryIds };
  }
  return { startsWith: `${resourceId}:` };
}

interface WhoopWebhookBody {
  user_id?: number | string;
  id?: number | string;
  type?: string;
}

/**
 * Process an authenticated + signature-verified WHOOP notification. Resolves
 * the `WhoopConnection` by `whoopUserId`, then either enqueues the matching
 * per-resource sync job (`*.updated`) or soft-deletes the matching rows
 * (`*.deleted`). The caller has already verified rate limit + path secret +
 * HMAC signature and parsed the body.
 */
export async function processWhoopNotification(
  body: WhoopWebhookBody,
): Promise<Response> {
  getEvent()?.setAuth({ auth_method: "webhook_secret" });

  const whoopUserId = body.user_id != null ? String(body.user_id) : null;
  const type = typeof body.type === "string" ? body.type : null;
  const resourceId = body.id != null ? String(body.id) : null;

  if (!whoopUserId || !type) {
    annotate({ action: { name: "whoop.webhook.ignored" } });
    return NextResponse.json({ status: "ignored" }, { status: 200 });
  }

  const connection = await prisma.whoopConnection.findUnique({
    where: { whoopUserId },
    select: { userId: true, user: { select: { deletionRequestedAt: true } } },
  });
  // A record pending deletion is frozen: its notifications sync nothing, and
  // the answer is the one an unknown account gets, so WHOOP stops retrying.
  if (!connection || connection.user?.deletionRequestedAt != null) {
    // Unknown / disconnected user. Return 200 so WHOOP stops retrying.
    annotate({ action: { name: "whoop.webhook.unknown_user" } });
    return NextResponse.json({ status: "unknown_user" }, { status: 200 });
  }

  const [resource, verb] = type.split(".");
  const queue = ownValue(WHOOP_RESOURCE_QUEUE, resource ?? "");

  if (verb === "deleted") {
    // Soft-delete every row derived from the deleted resource for this user.
    // See `deletedResourceExternalIdFilter` for why the match is per resource.
    if (resourceId) {
      const externalId = deletedResourceExternalIdFilter(resource, resourceId);
      // Collect the affected `(type, measuredAt)` pairs BEFORE the
      // soft-delete — the rollup tail below needs to know which
      // `(type, day)` buckets lose rows, and after the updateMany the
      // pre-image is gone.
      const affected = await prisma.measurement.findMany({
        where: {
          userId: connection.userId,
          source: "WHOOP",
          externalId,
          deletedAt: null,
        },
        select: { id: true, type: true, measuredAt: true },
      });
      // What the phone had sent of the same readings stands again.
      const { touched } = await takeBackReadings(
        connection.userId,
        "WHOOP",
        affected,
      );
      // Recompute the dirtied rollup buckets + drop the affected status
      // insights — without this the aggregates keep counting the
      // tombstoned rows forever (ghost-aggregate class). Best-effort
      // inside the helper; never fails the 200 to WHOOP.
      await afterProviderWrite({
        userId: connection.userId,
        provider: "whoop.webhook",
        touched,
      });
      if (resource === "workout") {
        // The Workout model carries no soft-delete column, so a deleted
        // WHOOP workout is removed outright (keyed by the canonical
        // `(userId, source, externalId)` unique).
        const { userId } = connection;
        const where = {
          userId,
          source: "WHOOP" as const,
          externalId: resourceId,
        };
        // Together with the mark on its day: without the workout nothing
        // else says that the day's strain has lost one.
        const gone = await prisma.$transaction(async (tx) => {
          const rows = await tx.workout.findMany({
            where,
            select: { startedAt: true },
          });
          await tx.workout.deleteMany({ where });
          await markStrainDaysStale(
            tx,
            userId,
            rows.map((w) => w.startedAt),
          );
          return rows.length;
        });
        if (gone > 0) invalidateUserMeasurements(userId);
      }
    }
    annotate({
      action: { name: "whoop.webhook.deleted" },
      meta: { resource: resource ?? "unknown" },
    });
    return NextResponse.json({ status: "ok" }, { status: 200 });
  }

  if (!queue) {
    // A resource type with no webhook-driven sync queue (e.g. cycle is
    // poll-only). Acknowledge so WHOOP doesn't retry.
    annotate({
      action: { name: "whoop.webhook.no_queue" },
      meta: { resource: resource ?? "unknown" },
    });
    return NextResponse.json({ status: "ignored" }, { status: 200 });
  }

  // `*.updated` (creates arrive as updates too). Enqueue the per-user
  // resource sync. The payload carries the resource id so the worker can do a
  // targeted fetch-by-id refresh — landing the exact record immediately rather
  // than waiting for the next overlap window to re-walk the collection.
  // A delivery during boot is sent once the boss is up rather than dropped.
  const outcome = await enqueueWhenBossReady("whoop-webhook", (boss) =>
    boss.send(queue, {
      userId: connection.userId,
      resourceId: resourceId ?? undefined,
    }),
  );
  if (outcome === "skipped") {
    getEvent()?.addWarning("whoop-webhook: pg-boss not initialised");
    return NextResponse.json({ status: "ok" }, { status: 200 });
  }

  annotate({
    action: { name: "whoop.webhook.enqueued" },
    meta: { resource: resource ?? "unknown" },
  });
  return NextResponse.json({ status: "ok" }, { status: 200 });
}
