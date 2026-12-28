/**
 * `POST /api/sparkyfitness/sync` — manually trigger a SparkyFitness sync for
 * the current user.
 *
 * Runs the 90-day month-by-month pass on first sync or once a day, and the
 * 14-day window otherwise. Answers with the shared `resolveSyncOutcome` shape
 * so the Settings card renders the same outcome line as Nightscout/Garmin.
 * Behind the `nutrients` module; rate-limited 5 requests per minute.
 */
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { resolveSyncOutcome } from "@/lib/outcome/written-outcome";
import { PRIVATE_ORIGIN_NOT_GRANTABLE_CODE } from "@/lib/private-origin-policy";
import { withDataChangeOrigin } from "@/lib/push-relay/data-changed";
import { checkRateLimit } from "@/lib/rate-limit";
import { getUserSparkyFitnessCredentials } from "@/lib/sparkyfitness/credentials";
import { SparkyFitnessPolicyError } from "@/lib/sparkyfitness/client";
import { syncUserSparkyFitness } from "@/lib/sparkyfitness/sync";

export const POST = apiHandler(async (request: Request) => {
  const { user } = await requireAuth();
  annotate({ action: { name: "sparkyfitness.sync" } });

  const gate = await requireModuleEnabled(user.id, "nutrients");
  if (!gate.enabled) return gate.response;

  const rl = await checkRateLimit(`sparkyfitness-sync:${user.id}`, 5, 60_000);
  if (!rl.allowed) {
    return apiError("Too many sync requests", 429, {
      errorCode: "rate_limited_self",
    });
  }

  const creds = await getUserSparkyFitnessCredentials(user.id);
  if (!creds) {
    return apiError("SparkyFitness is not connected", 409, {
      errorCode: "sparkyfitness.not_connected",
    });
  }

  try {
    const result = await withDataChangeOrigin(
      request.headers.get("x-device-id"),
      () => syncUserSparkyFitness(user.id),
    );
    return apiSuccess(resolveSyncOutcome(result));
  } catch (error) {
    if (error instanceof SparkyFitnessPolicyError) {
      const code =
        error.reasonCode === PRIVATE_ORIGIN_NOT_GRANTABLE_CODE
          ? PRIVATE_ORIGIN_NOT_GRANTABLE_CODE
          : "private_origin_not_approved";
      return apiError(
        "Private SparkyFitness access requires server operator approval",
        422,
        { errorCode: code },
      );
    }
    return apiError("SparkyFitness sync failed", 502);
  }
});
