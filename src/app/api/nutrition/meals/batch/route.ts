/**
 * `POST /api/nutrition/meals/batch` — meal entry ingest (#1116).
 *
 * Meals as a food tracker logged them: name, time, meal type and the
 * nutrients of that one meal, a detail layer under the day totals
 * (`POST /api/nutrients/batch`), which keep feeding every chart. The callers
 * of this route send their own day totals, so nothing here writes one.
 *
 * The day-total batch's posture throughout: a cookie session or the native
 * login's wildcard token writes `APPLE_HEALTH`, a narrow `measurements:write`
 * token (a bridge) writes `EXTERNAL`, and the body never names the source;
 * the opt-in `nutrients` module refuses ingest while off; the account's own
 * bulk bucket; `Idempotency-Key` replay; a body cap; one result per item.
 * The write itself is `@/lib/nutrition/meals/write`, shared with the Health
 * Connect paths.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, isScopedCredential, requireAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { markNotReplayable, withIdempotency } from "@/lib/idempotency";
import { withIngestAdmission } from "@/lib/ingest/admission";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { MEASUREMENTS_WRITE_SCOPE } from "@/lib/measurements/scopes";
import { MEAL_SOURCE, type MealSource } from "@/lib/nutrition/meals/shared";
import {
  deleteMealsByExternalId,
  writeMeals,
} from "@/lib/nutrition/meals/write";
import { ownRecord } from "@/lib/own-key";
import {
  MAX_MEAL_ITEMS_PER_BATCH,
  MEAL_BATCH_MAX_BYTES,
  mealBatchSchema,
} from "@/lib/validations/nutrition-meals";

const BATCH_RATE_LIMIT_MAX = 60;
const BATCH_RATE_LIMIT_WINDOW_MS = 60 * 1000;

export const POST = apiHandler(
  withIngestAdmission(withIdempotency<[NextRequest]>(postBatch)),
);

async function postBatch(request: NextRequest): Promise<Response> {
  // Names the bridge scope the day-total batch names: a food tracker that
  // posts day totals posts its meals with the same token. See
  // `@/lib/measurements/scopes` for why this is one scope, not two.
  const auth = await requireAuth(MEASUREMENTS_WRITE_SCOPE, {
    writeBucket: "own",
  });
  const { user } = auth;
  const scoped = isScopedCredential(auth);
  const source: MealSource = scoped
    ? MEAL_SOURCE.EXTERNAL
    : MEAL_SOURCE.APPLE_HEALTH;

  const gate = await requireModuleEnabled(user.id, "nutrients");
  if (!gate.enabled) return gate.response;

  const rl = await checkRateLimit(
    scoped
      ? `nutrition:meals:batch:bridge:${user.id}`
      : `nutrition:meals:batch:${user.id}`,
    BATCH_RATE_LIMIT_MAX,
    BATCH_RATE_LIMIT_WINDOW_MS,
  );
  if (!rl.allowed) {
    return apiError("Too many batch submissions, try again later", 429);
  }

  // Arrays are not capped in the schema: the cap answers below with its own
  // code, so a client can tell "split the batch" from "malformed".
  const parsed = await parseJsonBody(request, mealBatchSchema, {
    maxBytes: MEAL_BATCH_MAX_BYTES,
    action: "nutrition.meals.batch.invalid",
    countIssues: true,
    errorCode: "nutrition.meals.batch.invalid",
  });
  if (!parsed.ok) return parsed.error;
  if (
    parsed.data.meals.length + parsed.data.deletes.length >
    MAX_MEAL_ITEMS_PER_BATCH
  ) {
    return apiError(
      `A batch holds at most ${MAX_MEAL_ITEMS_PER_BATCH} items`,
      422,
      { errorCode: "nutrition.meals.batch.too_large" },
    );
  }
  const { meals, deletes } = parsed.data;

  const written = await writeMeals(
    prisma,
    user.id,
    source,
    meals.map((m) => ({
      externalId: m.externalId,
      occurredAt: new Date(m.occurredAt),
      endedAt: m.endedAt ? new Date(m.endedAt) : null,
      name: m.name ?? null,
      mealType: m.mealType ?? "unknown",
      nutrients: m.nutrients,
      replaces: m.replaces,
    })),
  );
  const hits = await deleteMealsByExternalId(prisma, user.id, source, deletes);

  const counts = { inserted: 0, updated: 0, unchanged: 0, skipped: 0 };
  const skippedByReason = ownRecord<number>();
  const mealResults = written.map((r, index) => {
    counts[r.status] += 1;
    if (r.status === "skipped") {
      skippedByReason[r.reason] = (skippedByReason[r.reason] ?? 0) + 1;
      return { index, status: r.status, reason: r.reason };
    }
    return { index, status: r.status, id: r.id, state: r.state };
  });
  const deleteResults = deletes.map((externalId, index) => ({
    index,
    status: hits.has(externalId)
      ? ("deleted" as const)
      : ("not_found" as const),
  }));
  const deleted = deleteResults.filter((d) => d.status === "deleted").length;

  // Counts only: never a name, a time, an amount or a state.
  const details = {
    source,
    processed: meals.length,
    ...counts,
    deletes: deletes.length,
    deleted,
    skippedByReason,
  };
  await auditLog("nutrition.meals.batch", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details,
  });
  annotate({
    action: { name: "nutrition.meals.batch" },
    meta: {
      source,
      processed: meals.length,
      inserted: counts.inserted,
      updated: counts.updated,
      unchanged: counts.unchanged,
      skipped: counts.skipped,
      deletes: deletes.length,
      skipped_by_reason: skippedByReason,
    },
  });

  const response = apiSuccess({
    processed: meals.length,
    ...counts,
    meals: mealResults,
    deletes: deleteResults,
  });
  if (skippedByReason.upsert_failed) markNotReplayable(response);
  return response;
}
