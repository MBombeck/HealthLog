/**
 * `PUT /api/environment/home` — set the account's coarse home location.
 *
 * The request and response keep their shape from before several homes
 * (#1759): the picked city (rounded lat/lon + label + IANA timezone) is saved
 * as a home, or the saved home for the same place is reused, and made active.
 * `since` is the instant it became active. Days before keep the home they
 * had. Coordinates are rounded to 1 decimal (about 11 km) as a
 * defence-in-depth floor even if a client sends finer values. A switch
 * enqueues a lookback fetch so weather appears without waiting for the nightly
 * tick. Module-gated; `userId` is narrowed from auth.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { homeLocationSchema } from "@/lib/validations/environment";
import { MAX_SAVED_HOMES, saveHome } from "@/lib/environment/homes";
import { enqueueEnvironmentFetch } from "@/lib/jobs/environment-fetch";
import { enqueueAirQualityHistory } from "@/lib/jobs/environment-air-quality-history";

export const PUT = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();

  const gate = await requireModuleEnabled(user.id, "environment");
  if (!gate.enabled) return gate.response;

  const parsed = await parseJsonBody(request, homeLocationSchema, {
    maxBytes: 4 * 1024,
    action: "environment.home.validation-failed",
    countIssues: true,
    errorCode: "environment.invalid",
  });
  if (!parsed.ok) return parsed.error;

  const { lat, lon, label, timezone } = parsed.data;
  const result = await saveHome(
    user.id,
    { lat, lon, label, timezone },
    { activate: true, ipAddress: getClientIp(request) },
  );
  if (result.outcome === "limit") {
    return apiError(
      `You already have ${MAX_SAVED_HOMES} saved homes. Remove one before adding another.`,
      409,
      { errorCode: "environment.home.limit_reached" },
    );
  }
  const activation = result.activation;
  if (!activation || activation.outcome === "not_found") {
    // The home was saved a moment ago on this account; only a concurrent
    // removal can get here.
    return apiError("Home not found", 404, {
      errorCode: "environment.home.not_found",
    });
  }

  if (activation.outcome === "activated") {
    // Kick a lookback refresh so recent days populate promptly. No-ops
    // cleanly when no worker is bound; the nightly cron still covers it.
    await enqueueEnvironmentFetch({ userId: user.id });
    // And the past: air quality for every earlier day with entries, in the
    // background and inside the request budget. A no-op while it is off.
    await enqueueAirQualityHistory(user.id);
  }

  annotate({
    action: { name: "environment.home.set" },
    meta: { outcome: activation.outcome, created: result.created },
  });

  return apiSuccess({
    home: {
      lat: result.home.lat,
      lon: result.home.lon,
      label: result.home.label ?? "",
      timezone: result.home.timezone,
      since: activation.activatedAt.toISOString(),
    },
  });
});
