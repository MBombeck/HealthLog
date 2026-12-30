/**
 * `DELETE /api/nutrition/meals/{id}` — delete one meal (#1116).
 *
 * A tombstone, not a row removal: the source re-posts its meals on every
 * sync, and a meal deleted here must not come back, also once the tombstone
 * is purged (`@/lib/nutrition/meals/import-keys`). Owner-scoped by
 * fetch-then-guard, so another account's id is a 404. The owner's own
 * session or wildcard token only: the meals come from the owner's tracker,
 * and a shared record's delegate reads them but does not remove them. The
 * name is never audited. A Health Connect meal's day total, which is derived
 * from the meals, is computed again for its day.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { underMeasurementLock } from "@/lib/export/restore-lock";
import { refreshHealthConnectDayTotals } from "@/lib/nutrition/meals/day-totals";
import { mealDeletionByPerson } from "@/lib/nutrition/meals/import-keys";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import { refreshSparkyFitnessMealDayTotals } from "@/lib/sparkyfitness/day-totals";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";

type RouteParams = { params: Promise<{ id: string }> };

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireAuth();
    const gate = await requireModuleEnabled(user.id, "nutrients");
    if (!gate.enabled) return gate.response;
    const { id } = await params;

    const existing = await prisma.mealEntry.findFirst({
      where: { id, userId: user.id, deletedAt: null },
      select: { id: true, source: true, occurredAt: true },
    });
    if (!existing) {
      return apiError("Meal not found", 404, {
        errorCode: "nutrition.meals.notFound",
      });
    }
    // A Health Connect day total is derived from its meals: the day the meal
    // was eaten is computed again without it, in the same transaction and
    // under the lock the meals are written with, so a failed refresh leaves the meal in place and the delete can be retried.
    const changed = await underMeasurementLock(prisma, user.id, async (tx) => {
      await tx.mealEntry.updateMany({
        where: { id, userId: user.id, deletedAt: null },
        data: mealDeletionByPerson(),
      });
      if (existing.source === MEAL_SOURCE.HEALTH_CONNECT) {
        const tz = user.timezone || DEFAULT_TIMEZONE;
        return refreshHealthConnectDayTotals(
          tx,
          user.id,
          tz,
          new Set([userDayKey(existing.occurredAt, tz)]),
        );
      }
      if (existing.source === MEAL_SOURCE.SPARKYFITNESS) {
        const tz = user.timezone || DEFAULT_TIMEZONE;
        return refreshSparkyFitnessMealDayTotals(
          tx,
          user.id,
          tz,
          new Set([userDayKey(existing.occurredAt, tz)]),
        );
      }
      return 0;
    });
    if (changed > 0) invalidateUserHealthContext(user.id);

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
