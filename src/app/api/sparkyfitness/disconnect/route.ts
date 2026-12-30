/**
 * `POST /api/sparkyfitness/disconnect` — disconnect the caller's SparkyFitness
 * instance.
 *
 * Clears the encrypted base URL, API key, and full-sync marker on `User`, and
 * parks the `sparkyfitness` ledger at `disconnected`. Meals and nutrient day
 * totals already imported are kept. Behind the `nutrients` module; own account
 * only.
 */
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import { markDisconnected } from "@/lib/integrations/status";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";

export const POST = apiHandler(async () => {
  const { user } = await requireAuth();
  annotate({ action: { name: "sparkyfitness.disconnect" } });

  const gate = await requireModuleEnabled(user.id, "nutrients");
  if (!gate.enabled) return gate.response;

  const rl = await checkRateLimit(
    `sparkyfitness-disconnect:${user.id}`,
    20,
    60_000,
  );
  if (!rl.allowed) {
    return apiError("Too many requests", 429, {
      errorCode: "sparkyfitness.rate_limited",
      headers: rateLimitHeaders(rl),
    });
  }

  const dbUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      sparkyfitnessUrlEncrypted: true,
      sparkyfitnessApiKeyEncrypted: true,
    },
  });

  if (
    !dbUser?.sparkyfitnessUrlEncrypted &&
    !dbUser?.sparkyfitnessApiKeyEncrypted
  ) {
    return apiError("No SparkyFitness connection", 404, {
      errorCode: "sparkyfitness.not_connected",
    });
  }

  await prisma.user.update({
    where: { id: user.id },
    data: {
      sparkyfitnessUrlEncrypted: null,
      sparkyfitnessApiKeyEncrypted: null,
      sparkyfitnessLastFullSyncAt: null,
    },
  });

  await auditLog("sparkyfitness.disconnect", { userId: user.id });
  await markDisconnected(user.id, "sparkyfitness");

  return apiSuccess({ disconnected: true as const });
});
