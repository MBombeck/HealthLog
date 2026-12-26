/**
 * `GET  /api/measurements/blood-pressure/home-week` — the guided home blood
 *        pressure week: the running one, one that ended in the last 30 days,
 *        or null.
 * `POST /api/measurements/blood-pressure/home-week` — start one.
 *
 * Everything a client shows is worked out here (`src/lib/bp-home-week/`):
 * which readings count, the state of each window, the means. Starting needs
 * MANAGE like a check-up reminder, because it makes the server remind.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { currentBpHomeWeek, startBpHomeWeek } from "@/lib/bp-home-week/service";
import { withIdempotency } from "@/lib/idempotency";
import { annotate } from "@/lib/logging/context";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { bpHomeWeekStartSchema } from "@/lib/validations/bp-home-week";

export const GET = apiHandler(async () => {
  const { user } = await requireRecordAuth("read", "measurements");
  const week = await currentBpHomeWeek(user.id, new Date());
  annotate({
    action: { name: "measurements.bp-home-week.read" },
    meta: {
      status: week?.status ?? "none",
      counted_readings: week?.progress.countedReadings ?? 0,
    },
  });
  return apiSuccess({ week });
});

export const POST = apiHandler(withIdempotency<[NextRequest]>(postWeek));

async function postWeek(request: NextRequest): Promise<Response> {
  const { user } = await requireRecordAuth("manage", "measurements");
  const parsed = await parseJsonBody(request, bpHomeWeekStartSchema, {
    maxBytes: 1024,
    action: "measurements.bp-home-week.validation-failed",
    countIssues: true,
    errorCode: "bpHomeWeek.invalid",
  });
  if (!parsed.ok) return parsed.error;

  const week = await startBpHomeWeek(
    user.id,
    parsed.data,
    await resolveUserTimezone(user.id),
    new Date(),
  );
  if (week === "already-active") {
    return apiError("A blood pressure week is already running", 409, {
      errorCode: "bpHomeWeek.alreadyActive",
    });
  }

  await auditLog("measurement.bp-home-week.start", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: { weekId: week.id, startDay: week.startDay },
  });
  annotate({
    action: {
      name: "measurements.bp-home-week.start",
      entity_type: "bp_home_week",
      entity_id: week.id,
    },
    meta: { reminders: week.reminders },
  });
  return apiSuccess({ week }, 201);
}
