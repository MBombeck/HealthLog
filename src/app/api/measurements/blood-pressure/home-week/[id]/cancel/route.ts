/**
 * `POST /api/measurements/blood-pressure/home-week/{id}/cancel` — end the
 * week early. The readings all stay; no further reminder goes out. A repeat
 * answers the same cancelled week.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { cancelBpHomeWeek } from "@/lib/bp-home-week/service";
import { annotate } from "@/lib/logging/context";

type RouteParams = { params: Promise<{ id: string }> };

export const POST = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireRecordAuth("manage", "measurements");
    const { id } = await params;
    const week = await cancelBpHomeWeek(user.id, id, new Date());
    if (week === "not-found") {
      return apiError("Blood pressure week not found", 404, {
        errorCode: "bpHomeWeek.notFound",
      });
    }
    if (week === "not-active") {
      return apiError("This blood pressure week is over", 409, {
        errorCode: "bpHomeWeek.notActive",
      });
    }

    await auditLog("measurement.bp-home-week.cancel", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { weekId: id },
    });
    annotate({
      action: {
        name: "measurements.bp-home-week.cancel",
        entity_type: "bp_home_week",
        entity_id: id,
      },
      meta: { counted_readings: week.progress.countedReadings },
    });
    return apiSuccess({ week });
  },
);
