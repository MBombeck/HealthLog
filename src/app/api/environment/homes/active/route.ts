/**
 * `PUT /api/environment/homes/active` — switch the active home (#1759).
 *
 * Takes `{ homeId }` and answers `{ activeHomeId, activatedAt }`. The switch
 * counts for the whole current UTC day, the last switch of a day wins, and
 * every earlier day keeps the home it had (`src/lib/environment/homes.ts`).
 * Switching to the home already active answers the same pair again and
 * writes nothing, queues nothing and audits nothing. An unknown id and
 * another account's id are the same 404.
 *
 * The only route that names `environment:home:activate`, so a token minted
 * for an automation (`POST /api/tokens/environment-home`) can switch homes on
 * its owner's account and do nothing else: it cannot read a home, list them,
 * or reach any other route. Cookie sessions and wildcard tokens are admitted
 * as everywhere. Thirty switches an hour per account; a switch queues the
 * lookback refresh so today's weather follows the person.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { activateHome } from "@/lib/environment/homes";
import { ENVIRONMENT_HOME_ACTIVATE_SCOPE } from "@/lib/environment/scopes";
import { activateHomeSchema } from "@/lib/validations/environment";
import { checkEnvironmentHomeSwitchRateLimit } from "@/lib/rate-limit";
import { enqueueEnvironmentFetch } from "@/lib/jobs/environment-fetch";

export const PUT = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth(ENVIRONMENT_HOME_ACTIVATE_SCOPE);

  const gate = await requireModuleEnabled(user.id, "environment");
  if (!gate.enabled) return gate.response;

  const rl = await checkEnvironmentHomeSwitchRateLimit(user.id);
  if (!rl.allowed) {
    annotate({ action: { name: "environment.home.activate.rate_limited" } });
    return apiError("Too many home switches. Please retry later.", 429, {
      errorCode: "environment.home.rate_limited",
    });
  }

  const parsed = await parseJsonBody(request, activateHomeSchema, {
    maxBytes: 1024,
    action: "environment.home.activate.validation-failed",
    errorCode: "environment.invalid",
  });
  if (!parsed.ok) return parsed.error;

  const result = await activateHome(user.id, parsed.data.homeId, {
    ipAddress: getClientIp(request),
  });
  if (result.outcome === "not_found") {
    annotate({
      action: { name: "environment.home.activate" },
      meta: { outcome: "not_found" },
    });
    return apiError("Home not found", 404, {
      errorCode: "environment.home.not_found",
    });
  }

  if (result.outcome === "activated") {
    await enqueueEnvironmentFetch({ userId: user.id });
  }

  annotate({
    action: {
      name: "environment.home.activate",
      entity_type: "environment_home",
      entity_id: result.activeHomeId,
    },
    meta: { outcome: result.outcome },
  });

  return apiSuccess({
    activeHomeId: result.activeHomeId,
    activatedAt: result.activatedAt.toISOString(),
  });
});
