/**
 * `POST /api/sparkyfitness/connect` — connect (or update) the caller's
 * SparkyFitness instance.
 *
 * Validates the URL against the exact private-origin policy and probes the
 * instance with a single-day food-entries fetch before storing anything. On
 * success the URL and read-only API key are encrypted at rest on `User`, the
 * `sparkyfitness` integration ledger is reset to connected, and the first
 * 90-day sync is enqueued best-effort. Behind the `nutrients` module; own
 * account only; rate-limited 10 attempts per minute.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { markReconnected } from "@/lib/integrations/status";
import { enqueueWhenBossReady } from "@/lib/jobs/boss-ready";
import { SPARKYFITNESS_SYNC_QUEUE } from "@/lib/jobs/integration-poll-queues";
import { annotate, getEvent } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import {
  INVALID_ORIGIN,
  PRIVATE_ORIGIN_NOT_GRANTABLE_CODE,
} from "@/lib/private-origin-policy";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import {
  probeSparkyFitness,
  SparkyFitnessApiError,
  SparkyFitnessPolicyError,
} from "@/lib/sparkyfitness/client";
import {
  configuredSparkyFitnessPrivateOrigins,
  evaluateSparkyFitnessUrl,
  SparkyFitnessOriginConfigError,
} from "@/lib/sparkyfitness/origin";
import { userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { sparkyfitnessConnectSchema } from "@/lib/validations/sparkyfitness";

export const POST = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();
  annotate({ action: { name: "sparkyfitness.connect" } });

  const gate = await requireModuleEnabled(user.id, "nutrients");
  if (!gate.enabled) return gate.response;

  const rl = await checkRateLimit(
    `sparkyfitness-connect:${user.id}`,
    10,
    60_000,
  );
  if (!rl.allowed) {
    return apiError("Too many connection attempts", 429, {
      errorCode: "sparkyfitness.rate_limited",
      headers: rateLimitHeaders(rl),
    });
  }

  const parsed = await parseJsonBody(request, sparkyfitnessConnectSchema, {
    maxBytes: 4 * 1024,
    errorCode: "sparkyfitness.invalid",
  });
  if (!parsed.ok) return parsed.error;

  let privateOrigins: ReadonlySet<string>;
  try {
    privateOrigins = configuredSparkyFitnessPrivateOrigins();
  } catch (err) {
    if (err instanceof SparkyFitnessOriginConfigError) {
      annotate({ meta: { refused: "operator_origin_list_invalid" } });
      return apiError(err.message, 422, { errorCode: "sparkyfitness.invalid" });
    }
    throw err;
  }

  const target = evaluateSparkyFitnessUrl(parsed.data.url, privateOrigins);
  if (!target.allowed || !target.baseUrl) {
    if (target.reasonCode === INVALID_ORIGIN) {
      return apiError(
        "Use the address of the SparkyFitness instance without credentials or a query",
        422,
        { errorCode: "sparkyfitness.invalid" },
      );
    }
    const reasonCode =
      target.reasonCode === PRIVATE_ORIGIN_NOT_GRANTABLE_CODE
        ? PRIVATE_ORIGIN_NOT_GRANTABLE_CODE
        : "private_origin_not_approved";
    annotate({ meta: { refused: reasonCode } });
    return apiError(
      "A SparkyFitness instance on a private network requires server operator approval",
      422,
      { errorCode: reasonCode },
    );
  }

  const baseUrl = target.baseUrl;
  const apiKey = parsed.data.apiKey;
  const tz = await resolveUserTimezone(user.id);
  const todayKey = userDayKey(new Date(), tz);

  try {
    await probeSparkyFitness({ baseUrl, apiKey }, todayKey, tz);
  } catch (err) {
    if (err instanceof SparkyFitnessPolicyError) {
      return apiError(
        "A SparkyFitness instance on a private network requires server operator approval",
        422,
        { errorCode: "private_origin_not_approved" },
      );
    }
    if (
      err instanceof SparkyFitnessApiError &&
      (err.status === 401 || err.status === 403)
    ) {
      return apiError(
        "SparkyFitness rejected the API key. Check the read-only key and try again.",
        422,
        { errorCode: "sparkyfitness.credentials_rejected" },
      );
    }
    annotate({
      meta: {
        sparkyfitness_probe_status:
          err instanceof SparkyFitnessApiError ? err.status : null,
      },
    });
    return apiError(
      "Could not reach the SparkyFitness instance. Check the address and that it is online.",
      422,
      { errorCode: "sparkyfitness.unreachable" },
    );
  }

  const previous = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      sparkyfitnessUrlEncrypted: true,
      sparkyfitnessLastFullSyncAt: true,
    },
  });
  const sameInstance =
    previous?.sparkyfitnessUrlEncrypted != null &&
    decrypt(previous.sparkyfitnessUrlEncrypted) === baseUrl;

  await prisma.user.update({
    where: { id: user.id },
    data: {
      sparkyfitnessUrlEncrypted: encrypt(baseUrl),
      sparkyfitnessApiKeyEncrypted: encrypt(apiKey),
      // Switching instances resets the full-sync marker so the new instance
      // runs the initial 90-day month-by-month pass.
      ...(sameInstance ? {} : { sparkyfitnessLastFullSyncAt: null }),
    },
  });

  await markReconnected(user.id, "sparkyfitness");
  await auditLog("sparkyfitness.connect", {
    userId: user.id,
    details: { privateOrigin: target.privateOriginApproved },
  });

  await enqueueWhenBossReady("sparkyfitness-sync", async (boss) => {
    await boss
      .send(SPARKYFITNESS_SYNC_QUEUE, { userId: user.id })
      .catch((err) =>
        getEvent()?.addWarning(
          `sparkyfitness-sync connect enqueue failed: ${err instanceof Error ? err.name : "unknown"}`,
        ),
      );
  });

  return apiSuccess({ connected: true as const });
});
