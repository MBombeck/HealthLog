/**
 * `GET /api/screen-time?days` — the screen-time days of the last `days`
 * local days (default 7, at most 90), oldest first: the day figures and what
 * the minutes went to, for the breakdown on `/insights/screen-time`.
 *
 * Read on the measurements section of a shared record, the measurement
 * reads' rule. The per-app level is served to the record's own owner only:
 * someone reading a shared record gets the day figures and the categories,
 * never app names.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { readScreenTimeDays } from "@/lib/screen-time/read";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { screenTimeQuerySchema } from "@/lib/validations/screen-time";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async (request: NextRequest) => {
  const { user, actor } = await requireRecordAuth("read", "measurements");

  const parsed = screenTimeQuerySchema.safeParse({
    days: request.nextUrl.searchParams.get("days") ?? undefined,
  });
  if (!parsed.success) {
    return returnAllZodIssues(parsed.error, 422, {
      errorCode: "screen_time.list.invalid",
    });
  }

  const includeApps = actor.id === user.id;
  const result = await readScreenTimeDays(prisma, {
    userId: user.id,
    timezone: await resolveUserTimezone(user.id),
    days: parsed.data.days,
    includeApps,
  });
  annotate({
    action: { name: "screen_time.list" },
    meta: { days: result.days.length, apps_served: includeApps },
  });
  return apiSuccess(result);
});
