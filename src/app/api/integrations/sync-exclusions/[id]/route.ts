/**
 * `DELETE /api/integrations/sync-exclusions/{id}` (#1814): switch a metric
 * back on, or stop ignoring a date range. What the range hid stays deleted;
 * readings synced from now on are stored again. Own record only; another
 * account's rule answers 404.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { annotate } from "@/lib/logging/context";
import { removeSyncExclusion } from "@/lib/sync-exclusions/service";

type RouteParams = { params: Promise<{ id: string }> };

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireAuth();
    const { id } = await params;
    const removed = await removeSyncExclusion(user.id, id);
    if (!removed) return apiError("Rule not found", 404);
    await auditLog("integrations.sync_exclusion.remove", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { source: removed.source, type: removed.type },
    });
    annotate({
      action: { name: "integrations.sync_exclusion.remove" },
      meta: { source: removed.source, type: removed.type },
    });
    return apiSuccess({ deleted: true });
  },
);
