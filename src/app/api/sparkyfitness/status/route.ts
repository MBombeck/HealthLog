/**
 * `GET /api/sparkyfitness/status` — SparkyFitness connection status for the
 * current user.
 *
 * Returns the connect marker and unified `health` from the shared loader. The
 * stored URL and API key are never returned. Behind the `nutrients` module;
 * own account only.
 */
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiSuccess } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { loadOneConnectionHealth } from "@/lib/integrations/connection-health-load";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async () => {
  const { user } = await requireAuth();
  annotate({ action: { name: "sparkyfitness.status" } });

  const gate = await requireModuleEnabled(user.id, "nutrients");
  if (!gate.enabled) return gate.response;

  const dbUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      sparkyfitnessUrlEncrypted: true,
      sparkyfitnessApiKeyEncrypted: true,
      sparkyfitnessLastFullSyncAt: true,
    },
  });

  const configured =
    !!dbUser?.sparkyfitnessUrlEncrypted &&
    !!dbUser?.sparkyfitnessApiKeyEncrypted;

  if (!configured) {
    return apiSuccess({
      connected: false,
      configured: false,
      lastFullSyncAt: null,
      health: null,
    });
  }

  return apiSuccess({
    connected: true,
    configured: true,
    lastFullSyncAt: dbUser.sparkyfitnessLastFullSyncAt?.toISOString() ?? null,
    health: await loadOneConnectionHealth(user.id, "sparkyfitness"),
  });
});
