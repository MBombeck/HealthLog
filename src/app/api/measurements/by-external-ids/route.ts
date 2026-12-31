/**
 * `DELETE /api/measurements/by-external-ids` — iOS deletion reconciliation.
 *
 * HealthKit's API does not surface a stream of deleted UUIDs, so the
 * iOS client performs a periodic 30-day window reconciliation: it pulls
 * the current set of HealthKit sample UUIDs in the window and posts the
 * externalIds the server holds that are no longer present. This endpoint
 * accepts that batch-delete list and soft-deletes every matching row owned
 * by the calling user (v1.7.0 — sets `deletedAt` + bumps `syncVersion`
 * rather than removing the row, so deletions surface as tombstones on the
 * `/api/sync/changes` delta feed).
 *
 * Origin scope (v1.25, iOS #35): the delete only touches rows the iOS
 * client minted through its HealthKit ingestion path (`source =
 * APPLE_HEALTH`). An externalId the app never minted — an integration- or
 * manually-sourced row that happens to collide on externalUUID — is a
 * no-op, never a delete. Defence-in-depth so a foreign HealthKit sample
 * with a colliding UUID cannot be tombstoned by this reconciliation. A
 * request with `source: "CLINIC"` touches the vital signs from clinical
 * records instead (#2175), and nothing else.
 *
 * Idempotency contract:
 *   - Cross-user safety: rows owned by another user are silently skipped
 *     (Prisma's `updateMany` with `userId` in the where-clause guarantees
 *     this), so a duplicate / replayed delete is a no-op rather than a
 *     401. The `deletedAt: null` guard makes a replay touch zero rows
 *     and return `deletedCount: 0`.
 *   - Empty arrays return `{ deletedCount: 0 }` with 200 — the iOS
 *     client should not consider that a failure.
 *   - `computedAt` (optional) says when the phone found the `stats:` rows of
 *     the list empty. It stays on their tombstones, so a day total or a
 *     heart-rate window computed before it and delivered late is refused
 *     (`stale`) instead of bringing the row back, and a row computed after it
 *     is not deleted. Samples in the list have no computation and ignore it.
 *   - The batch cap mirrors the ingest path (`/api/measurements/batch`)
 *     so the two surfaces share the same operational ceiling.
 */
import { NextRequest } from "next/server";
import { z } from "zod/v4";

import type {
  MeasurementSource,
  MeasurementType,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import {
  apiError,
  apiSuccess,
  apiValidationError,
  getClientIp,
  safeJson,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { CLINIC_SOURCE } from "@/lib/measurements/clinic-readings";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { appleHealthDeletion } from "@/lib/sync/tombstone-repost";
import { isStatsExternalId } from "@/lib/measurements/batch-ingest/entries";
import { clockHorizon, sentComputedAt } from "@/lib/measurements/computed-at";
import { isoDateTime } from "@/lib/validations/datetime";

const MAX_BATCH_ENTRIES = 500;
const APP_MINTED_SOURCES = [
  "APPLE_HEALTH",
  CLINIC_SOURCE,
] as const satisfies readonly MeasurementSource[];

const payloadSchema = z
  .object({
    externalIds: z
      .array(z.string().min(1).max(120))
      .min(0)
      .max(MAX_BATCH_ENTRIES),
    /**
     * Whose rows the ids name: the app's own samples unless it says these are
     * vital signs from clinical records, whose ids the server made.
     */
    source: z.enum(APP_MINTED_SOURCES).default("APPLE_HEALTH"),
    computedAt: isoDateTime().optional(),
  })
  .strict();

/**
 * The rows to delete and what their tombstones carry. With `computedAt` the
 * `stats:` rows go by themselves: only those computed no later, and stamped.
 */
function deletions(externalIds: string[], computedAt: Date | null) {
  if (!computedAt) return [{ ids: externalIds, only: {}, stamp: {} }];
  return [
    {
      ids: externalIds.filter((id) => isStatsExternalId(id)),
      only: {
        OR: [
          { statsComputedAt: null },
          { statsComputedAt: { lte: computedAt } },
          { statsComputedAt: { gt: clockHorizon() } },
        ],
      },
      stamp: { statsComputedAt: computedAt },
    },
    {
      ids: externalIds.filter((id) => !isStatsExternalId(id)),
      only: {},
      stamp: {},
    },
  ].filter((d) => d.ids.length > 0);
}

export const DELETE = apiHandler(deleteByExternalIds);

async function deleteByExternalIds(request: NextRequest): Promise<Response> {
  const { user } = await requireAuth();

  const { data: rawBody, error: jsonError } = await safeJson<unknown>(request, {
    maxBytes: 256 * 1024,
  });
  if (jsonError) return jsonError;

  // Distinguish "too many entries" from "validation failed" so the iOS
  // client surfaces a useful diagnostic — same shape the ingest endpoint
  // uses for its symmetric cap.
  if (
    typeof rawBody === "object" &&
    rawBody !== null &&
    "externalIds" in rawBody &&
    Array.isArray((rawBody as { externalIds: unknown }).externalIds) &&
    (rawBody as { externalIds: unknown[] }).externalIds.length >
      MAX_BATCH_ENTRIES
  ) {
    return apiError(`Batch exceeds the ${MAX_BATCH_ENTRIES}-entry limit`, 422, {
      errorCode: "measurement.delete.too_large",
    });
  }

  const parsed = payloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return apiValidationError(
      parsed.error.issues[0]?.message ?? "Invalid batch",
      sanitiseZodIssues(parsed.error.issues),
      422,
    );
  }

  const { externalIds, source } = parsed.data;

  if (externalIds.length === 0) {
    annotate({
      action: { name: "measurement.delete.by_external_ids" },
      meta: { processed: 0, deleted: 0 },
    });
    return apiSuccess({ deletedCount: 0 });
  }

  // v1.7.0 — soft-delete instead of a hard `deleteMany`. Flipping
  // `deletedAt` (+ bumping `syncVersion`) keeps the row so the
  // `/api/sync/changes` delta feed surfaces it as a tombstone keyed on
  // `externalId` for paired clients that were offline at delete time.
  // Every list / analytics / rollup read already filters
  // `deletedAt: null`, so a tombstoned row is invisible to normal reads.
  //
  // The userId predicate stays the cross-user 404 guard: rows belonging
  // to other users are simply not matched. The `deletedAt: null` guard
  // makes a replayed reconciliation idempotent — already-tombstoned rows
  // are not re-touched and `deletedCount` counts only rows newly
  // tombstoned by this call. We pre-fetch the (type, measuredAt) tuples
  // of the live matches so the rollup recompute below knows which
  // buckets to refresh.
  //
  // v1.25 (iOS #35) — scope to the app's HealthKit ingestion source
  // (`APPLE_HEALTH`). This reconciliation removes HealthKit samples the
  // iOS client minted; only `source = APPLE_HEALTH` rows are app-minted on
  // this path. Defence-in-depth against a colliding externalId: an
  // integration- or manually-sourced row (WITHINGS / OURA / MANUAL / …)
  // that happens to share an externalUUID with a now-absent HealthKit
  // sample is NOT app-minted, so it falls outside the predicate and the
  // delete is a no-op for it rather than tombstoning a foreign-origin row.
  //
  // A clinic's reading comes through the app too, but the app's periodic
  // reconciliation posts every id its samples no longer hold, and these ids
  // are never among them. So they go only when the request names `CLINIC`.

  const affectedRows: Array<{ type: MeasurementType; measuredAt: Date }> = [];
  const result = { count: 0 };
  // Stamped as Apple Health's deletion: a re-post of the sample (it came
  // back in HealthKit) may write it again, unlike one deleted in HealthLog
  // (`tombstone-repost.ts`).
  const deletion = appleHealthDeletion();
  const groups = deletions(
    externalIds,
    parsed.data.computedAt ? sentComputedAt(parsed.data.computedAt) : null,
  );
  for (const { ids, only, stamp } of groups) {
    affectedRows.push(
      ...(await prisma.measurement.findMany({
        where: {
          userId: user.id,
          source,
          externalId: { in: ids },
          deletedAt: null,
          ...only,
        },
        select: { type: true, measuredAt: true },
      })),
    );
    const { count } = await underMeasurementLock(
      prisma,
      user.id,
      async (tx) => {
        const deleted = await tx.measurement.updateMany({
          where: {
            userId: user.id,
            source,
            externalId: { in: ids },
            deletedAt: null,
            ...only,
          },
          data: { ...deletion, ...stamp, syncVersion: { increment: 1 } },
        });
        // A copy a direct reading replaced is gone from Apple Health now as
        // well, so it must not stand in for that reading later. Nothing visible
        // changes, and it does not count as deleted.
        await tx.measurement.updateMany({
          where: {
            userId: user.id,
            source,
            externalId: { in: ids },
            replacedByDirectAt: { not: null },
          },
          data: { ...deletion, replacedByDirectAt: null },
        });
        return deleted;
      },
    );
    result.count += count;
  }

  await auditLog("measurement.delete.by_external_ids", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: { processed: externalIds.length, deleted: result.count },
  });

  annotate({
    action: { name: "measurement.delete.by_external_ids" },
    meta: { processed: externalIds.length, deleted: result.count },
  });

  // v1.4.34 — bust per-user analytics + achievements + workouts
  // caches when at least one row deleted so the next read reflects the
  // reconciliation. A 0-delete batch is a no-op and skips the eviction.
  if (result.count > 0) {
    invalidateUserMeasurements(user.id);

    // v1.37.19 — shared post-mutation tail (identities collected
    // BEFORE the destructive statement, while readable).
    await afterMeasurementMutation(user.id, affectedRows, { source: "sync" });
  }

  return apiSuccess({ deletedCount: result.count });
}
