/**
 * `GET /api/integrations/sync-exclusions?source=` and
 * `POST /api/integrations/sync-exclusions` (#1814): per integration, the
 * metrics the person keeps out of the sync and the date ranges of a metric
 * they ignore.
 *
 * - GET answers the metrics the source has written (and any a rule names)
 *   with the rules.
 * - POST switches a metric off (no `from`/`to`) or ignores a range of it
 *   (`from` and `to`). A range also deletes, as the person's own deletion,
 *   what is already stored from that source for that metric in it, so no
 *   later correction from the provider brings it back; the answer counts
 *   them as `hidden`. The same rule again answers the existing one (200)
 *   and hides what its range holds again; past `MAX_SYNC_EXCLUSIONS` rules
 *   the answer is 409 `integrations.sync-exclusions.limit_reached`.
 *
 * Own record only: `requireAuth()` admits a cookie session or a wildcard
 * token. Every sync drops a matching reading before it is stored
 * (`src/lib/sync-exclusions/filter.ts`).
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  getClientIp,
  returnAllZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { annotate } from "@/lib/logging/context";
import { checkRateLimit } from "@/lib/rate-limit";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { MAX_SYNC_EXCLUSIONS } from "@/lib/sync-exclusions/filter";
import {
  addSyncExclusion,
  listSyncExclusions,
} from "@/lib/sync-exclusions/service";
import {
  addSyncExclusionSchema,
  listSyncExclusionsQuery,
} from "@/lib/validations/sync-exclusions";

export const GET = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();
  const parsed = listSyncExclusionsQuery.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  );
  if (!parsed.success) return returnAllZodIssues(parsed.error);
  const view = await listSyncExclusions(user.id, parsed.data.source);
  annotate({
    action: { name: "integrations.sync_exclusions.list" },
    meta: { source: view.source, rules: view.rules.length },
  });
  return apiSuccess({
    source: view.source,
    types: view.types,
    rules: view.rules.map((r) => ({
      id: r.id,
      type: r.type,
      from: r.fromAt?.toISOString() ?? null,
      to: r.toAt?.toISOString() ?? null,
    })),
  });
});

export const POST = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();
  const rl = await checkRateLimit(
    `integrations:sync-exclusions:${user.id}`,
    60,
    60 * 1000,
  );
  if (!rl.allowed) return apiError("Too many changes, try again later", 429);

  const parsed = await parseJsonBody(request, addSyncExclusionSchema, {
    maxBytes: 2 * 1024,
    errorCode: "integrations.sync-exclusions.invalid",
  });
  if (!parsed.ok) return parsed.error;
  const body = parsed.data;

  const outcome = await addSyncExclusion(user.id, {
    source: body.source,
    type: body.type,
    fromAt: body.from,
    toAt: body.to,
  });
  const range = body.from !== undefined;
  if (outcome.kind === "limit") {
    annotate({
      action: { name: "integrations.sync_exclusion.add" },
      meta: { source: body.source, type: body.type, range, outcome: "limit" },
    });
    return apiError(
      `You already keep ${MAX_SYNC_EXCLUSIONS} rules. Remove one before adding another.`,
      409,
      { errorCode: "integrations.sync-exclusions.limit_reached" },
    );
  }
  if (outcome.hidden > 0) {
    invalidateUserMeasurements(user.id);
    await afterMeasurementMutation(user.id, outcome.touched, {
      source: "manual",
      label: "sync-exclusions",
      // As for the list's delete: a range can hold years of readings.
      refold: "queued",
    });
  }
  if (outcome.kind === "exists") {
    return apiSuccess({ id: outcome.id, hidden: outcome.hidden });
  }

  await auditLog("integrations.sync_exclusion.add", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: {
      source: body.source,
      type: body.type,
      range,
      hidden: outcome.hidden,
    },
  });
  annotate({
    action: { name: "integrations.sync_exclusion.add" },
    meta: {
      source: body.source,
      type: body.type,
      range,
      hidden: outcome.hidden,
    },
  });
  return apiSuccess({ id: outcome.id, hidden: outcome.hidden }, 201);
});
