/**
 * `POST /api/sparkyfitness/test` — probe the stored SparkyFitness connection.
 *
 * Answers the shared integration probe shape (`{ ok: true, latencyMs }`). A
 * failed probe answers 502 with one of the shared probe classes
 * (`credentials_rejected`, `rate_limited`, `upstream_error`, `timeout`,
 * `url_not_public`, `connection_failed`); 422 `not_configured` without a
 * connection. Behind the `nutrients` module; rate-limited 5 requests/min.
 */
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { checkRateLimit } from "@/lib/rate-limit";
import { SafeFetchError } from "@/lib/safe-fetch";
import {
  probeSparkyFitness,
  SparkyFitnessApiError,
  SparkyFitnessPolicyError,
} from "@/lib/sparkyfitness/client";
import { getUserSparkyFitnessCredentials } from "@/lib/sparkyfitness/credentials";
import { userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";

export const dynamic = "force-dynamic";

const TIMEOUT_MS = 5_000;

function categoriseProbeError(error: unknown): {
  code: string;
  message: string;
} {
  if (error instanceof SparkyFitnessPolicyError) {
    return {
      code: "url_not_public",
      message:
        "The instance is on a private network the operator has not approved",
    };
  }
  if (error instanceof SparkyFitnessApiError) {
    if (error.status === 401 || error.status === 403) {
      return {
        code: "credentials_rejected",
        message: "SparkyFitness rejected the API key",
      };
    }
    if (error.status === 429) {
      return {
        code: "rate_limited",
        message: "SparkyFitness rate-limited the request",
      };
    }
    if (error.status !== null && error.status >= 500) {
      return {
        code: "upstream_error",
        message: "SparkyFitness returned an error",
      };
    }
  }
  if (error instanceof SafeFetchError && error.kind === "timeout") {
    return { code: "timeout", message: "SparkyFitness request timed out" };
  }
  if (error instanceof SafeFetchError && error.kind === "private_host") {
    return {
      code: "url_not_public",
      message:
        "The instance is on a private network the operator has not approved",
    };
  }
  return {
    code: "connection_failed",
    message: "SparkyFitness connection failed",
  };
}

export const POST = apiHandler(async () => {
  const { user } = await requireAuth();
  annotate({ action: { name: "sparkyfitness.test" } });

  const gate = await requireModuleEnabled(user.id, "nutrients");
  if (!gate.enabled) return gate.response;

  const rl = await checkRateLimit(`sparkyfitness-test:${user.id}`, 5, 60_000);
  if (!rl.allowed) {
    return apiError("Too many test requests", 429, {
      errorCode: "rate_limited_self",
    });
  }

  const creds = await getUserSparkyFitnessCredentials(user.id);
  if (!creds) {
    return apiError("SparkyFitness not connected", 422, {
      errorCode: "not_configured",
    });
  }

  const tz = await resolveUserTimezone(user.id);
  const todayKey = userDayKey(new Date(), tz);
  const start = performance.now();

  try {
    await probeSparkyFitness(
      { baseUrl: creds.baseUrl, apiKey: creds.apiKey },
      todayKey,
      tz,
      TIMEOUT_MS,
    );
    const latencyMs = Math.round(performance.now() - start);
    return apiSuccess({ ok: true as const, latencyMs });
  } catch (err) {
    const cat = categoriseProbeError(err);
    annotate({
      meta: {
        sparkyfitness_test_status:
          err instanceof SparkyFitnessApiError ? err.status : null,
        sparkyfitness_test_code: cat.code,
      },
    });
    return apiError(cat.message, 502, { errorCode: cat.code });
  }
});
