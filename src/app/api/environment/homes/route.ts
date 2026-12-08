/**
 * `POST /api/environment/homes` — save a home (#1759).
 *
 * Takes the same body as `PUT /api/environment/home` (a picked city: rounded
 * lat/lon, label, IANA zone) and answers the saved home with 201, or with 200
 * when the same place was saved before (the saved one is returned, nothing is
 * added). The first home of an account becomes active at once; any later one
 * waits for `PUT /api/environment/homes/active`. At most twenty saved homes.
 *
 * The list itself rides `GET /api/environment` (`homes`, `activeHomeId`).
 * Module-gated; `userId` is narrowed from auth.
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

export const POST = apiHandler(async (request: NextRequest) => {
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
    { ipAddress: getClientIp(request) },
  );
  if (result.outcome === "limit") {
    return apiError(
      `You already have ${MAX_SAVED_HOMES} saved homes. Remove one before adding another.`,
      409,
      { errorCode: "environment.home.limit_reached" },
    );
  }

  if (result.activation?.outcome === "activated") {
    await enqueueEnvironmentFetch({ userId: user.id });
    await enqueueAirQualityHistory(user.id);
  }

  annotate({
    action: {
      name: "environment.home.save",
      entity_type: "environment_home",
      entity_id: result.home.id,
    },
    meta: {
      created: result.created,
      activated: result.activation?.outcome === "activated",
    },
  });

  return apiSuccess({ home: result.home }, result.created ? 201 : 200);
});
