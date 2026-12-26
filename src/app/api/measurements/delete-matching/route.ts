/**
 * `POST /api/measurements/delete-matching` — "Delete all matching" on the
 * measurement list (#1815).
 *
 * Body: the list's filters (`type`, `sourceEq`, `from`, `to`, `valueMin`,
 * `valueMax`, at least one of the first four), and either
 *
 *   - `preview: true`: answers what the confirmation shows, nothing changes:
 *     `{ count, earliest, latest, types, sources }`;
 *   - `expectedCount`: the count the person confirmed. Every matching
 *     reading is tombstoned on the server, in bounded chunks, and the answer
 *     is `{ deleted }`. When the match no longer holds that many readings (a
 *     sync landed since the preview), nothing is deleted and the answer is
 *     409 `measurement.delete-matching.count_changed` with the new `count`.
 *
 * The owner's alone (`requireAuth()`): a cookie session or a wildcard token
 * on the caller's own record, or the guardian of a managed profile, who holds
 * its owner's rights. An adult's delegate is refused even with MANAGE, with an
 * audit row, because every matched reading is stamped as the person's own
 * deletion and no sync brings it back; a delegate keeps the selection and the
 * single-row delete. A narrow Bearer token is refused. `measurements/restore`
 * can still return single rows. Computed scores are never matched. One audit
 * row per delete.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { heldMeasurementTypes } from "@/lib/http/newer-names";
import { withIdempotency } from "@/lib/idempotency";
import { checkRateLimit } from "@/lib/rate-limit";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import {
  deleteMatching,
  previewDeleteMatching,
} from "@/lib/measurements/delete-matching";
import { deleteMatchingMeasurementsSchema } from "@/lib/validations/measurement";

const RATE_LIMIT_MAX = 30;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

export const POST = apiHandler(
  withIdempotency<[NextRequest]>(postDeleteMatching),
);

async function postDeleteMatching(request: NextRequest): Promise<Response> {
  const auth = await requireAuth(undefined, { auditSessionRefusal: true });
  const { user, actor } = auth;

  // Keyed on the actor, like the selection delete: a guardian spends their
  // own allowance, not the profile's.
  const rl = await checkRateLimit(
    `measurements:delete-matching:${actor.id}`,
    RATE_LIMIT_MAX,
    RATE_LIMIT_WINDOW_MS,
  );
  if (!rl.allowed) {
    return apiError("Too many deletions, try again later", 429);
  }

  const parsed = await parseJsonBody(
    request,
    deleteMatchingMeasurementsSchema,
    {
      maxBytes: 4 * 1024,
      errorCode: "measurement.delete-matching.invalid",
    },
  );
  if (!parsed.ok) return parsed.error;

  const body = parsed.data;
  // Field by field: the body's own keys never reach the query.
  const filter = {
    type: body.type,
    sourceEq: body.sourceEq,
    from: body.from,
    to: body.to,
    valueMin: body.valueMin,
    valueMax: body.valueMax,
    // What this app's list left out is not part of "all matching".
    hidden: { types: heldMeasurementTypes(auth, request), readiness: false },
  };
  const filterMeta = {
    type: body.type ?? null,
    source: body.sourceEq ?? null,
    from: body.from?.toISOString() ?? null,
    to: body.to?.toISOString() ?? null,
    valueRange: body.valueMin != null || body.valueMax != null,
  };

  if (body.preview) {
    const preview = await previewDeleteMatching(user.id, filter);
    annotate({
      action: { name: "measurement.delete.matching.preview" },
      meta: { ...filterMeta, count: preview.count },
    });
    return apiSuccess({
      count: preview.count,
      earliest: preview.earliest?.toISOString() ?? null,
      latest: preview.latest?.toISOString() ?? null,
      types: preview.types,
      sources: preview.sources,
    });
  }

  const outcome = await deleteMatching(user.id, filter, body.expectedCount!);
  if (outcome.kind === "count_changed") {
    annotate({
      action: { name: "measurement.delete.matching" },
      meta: { ...filterMeta, outcome: "count_changed", count: outcome.count },
    });
    return apiError("The matching readings changed since the preview", 409, {
      errorCode: "measurement.delete-matching.count_changed",
      count: outcome.count,
    });
  }

  await auditLog("measurement.delete.matching", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: { ...filterMeta, count: outcome.deleted },
  });
  annotate({
    action: { name: "measurement.delete.matching" },
    meta: { ...filterMeta, outcome: "deleted", count: outcome.deleted },
  });

  if (outcome.deleted > 0) {
    invalidateUserMeasurements(user.id);
    // The days are refolded on the rollup queue, not before the answer: a
    // filter can match years of readings, and the charts catch up as the
    // jobs run.
    await afterMeasurementMutation(user.id, outcome.touched, {
      source: "manual",
      label: "measurements delete-matching",
      refold: "queued",
    });
  }

  return apiSuccess({ deleted: outcome.deleted });
}
