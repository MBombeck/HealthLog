/**
 * `DELETE /api/nutrition/meals/{id}` — delete one meal (#1116).
 *
 * A tombstone, not a row removal: the source re-posts its meals on every
 * sync, and a meal deleted here must not come back. Owner-scoped by
 * fetch-then-guard, so another account's id is a 404. The owner's own
 * session or wildcard token only: the meals come from the owner's tracker,
 * and a shared record's delegate reads them but does not remove them. The
 * name is never audited.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { requireModuleEnabled } from "@/lib/modules/gate";

type RouteParams = { params: Promise<{ id: string }> };

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireAuth();
    const gate = await requireModuleEnabled(user.id, "nutrients");
    if (!gate.enabled) return gate.response;
    const { id } = await params;

    const existing = await prisma.mealEntry.findFirst({
      where: { id, userId: user.id, deletedAt: null },
      select: { id: true, source: true },
    });
    if (!existing) {
      return apiError("Meal not found", 404, {
        errorCode: "nutrition.meals.notFound",
      });
    }
    await prisma.mealEntry.updateMany({
      where: { id, userId: user.id, deletedAt: null },
      data: { deletedAt: new Date() },
    });

    await auditLog("nutrition.meals.delete", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { mealId: id, source: existing.source },
    });
    annotate({
      action: {
        name: "nutrition.meals.delete",
        entity_type: "meal-entry",
        entity_id: id,
      },
    });
    return apiSuccess({ id, deleted: true as const });
  },
);
