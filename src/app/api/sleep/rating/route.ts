/**
 * PUT /api/sleep/rating     body { date: "YYYY-MM-DD", rating: 1..5 }
 *
 * The person's own rating of a night (`src/lib/sleep/rating.ts`): one per
 * wake day, the key `GET /api/sleep/night?date=` answers for, which returns
 * it as `rating`. A second PUT for the same night overwrites the first. A
 * night after today, or more than a year back, is refused. The
 * rating is a reading like any other: the measurement list shows it and
 * deletes it. A night in the future is refused; any past night can be rated.
 *
 * Auth: cookie session or a full-access Bearer (`requireRecordAuth`, no
 * narrow scope), writing the record in hand. Gated on the sleep module.
 *
 * A delegate with write access may rate a night of the record that never had
 * a rating, deliberately: the rating is the person's account of the night, and someone who enters the
 * record's readings for them (a carer, a guardian) may enter it the way they
 * enter the night's other readings by hand. Rating a night again, or one whose
 * rating was deleted, needs "manage", as editing any reading does. The audit
 * row names the delegate as actor. The start page asks only the person on their own record
 * (`offersSleepAsk`); a delegate's answer there would be about their own
 * night, not the record's. Listed in `DELEGABLE_WRITE_ROUTES`
 * (`sharing-surface-guard.test.ts`).
 */
import type { NextRequest } from "next/server";

import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { parseJsonBody } from "@/lib/api/body";
import { invalidateUserMeasurements } from "@/lib/cache/invalidate";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { afterMeasurementMutation } from "@/lib/rollups/after-measurement-mutation";
import { grantIdAllows } from "@/lib/sharing/grant-access";
import { refuseReplacement } from "@/lib/sharing/refuse-replacement";
import {
  addSleepRating,
  SLEEP_RATING_TYPE,
  writeSleepRating,
} from "@/lib/sleep/rating";
import { shiftDateKey, userDayKey } from "@/lib/tz/format";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { putSleepRatingSchema } from "@/lib/validations/sleep-rating";

export const dynamic = "force-dynamic";

/** The oldest night a rating may name, in days before today. */
const SLEEP_RATING_MAX_AGE_DAYS = 366;

// A tap per night; the limit only caps a runaway client loop.
const RATING_RATE_LIMIT = 30;
const RATING_WINDOW_MS = 60_000;

async function limited(userId: string) {
  const rl = await checkRateLimit(
    `sleep-rating:${userId}`,
    RATING_RATE_LIMIT,
    RATING_WINDOW_MS,
  );
  if (rl.allowed) return null;
  const response = apiError("Too many requests", 429);
  for (const [k, v] of Object.entries(rateLimitHeaders(rl))) {
    response.headers.set(k, v);
  }
  return response;
}

export const PUT = apiHandler(async (req: NextRequest) => {
  const { user, grantId } = await requireRecordAuth("write", "measurements");
  const gate = await requireModuleEnabled(user.id, "sleep");
  if (!gate.enabled) return gate.response;
  const refused = await limited(user.id);
  if (refused) return refused;

  const parsed = await parseJsonBody(req, putSleepRatingSchema, {
    maxBytes: 1024,
  });
  if (!parsed.ok) return parsed.error;
  const { date, rating } = parsed.data;

  const tz = await resolveUserTimezone(user.id);
  const today = userDayKey(new Date(), tz);
  // A diary entry is of a night not long ago: at most a year back.
  if (date < shiftDateKey(today, -SLEEP_RATING_MAX_AGE_DAYS)) {
    return apiError("A night more than a year back cannot be rated", 422, {
      errorCode: "sleep.rating.too_old",
    });
  }
  if (date > today) {
    return apiError("A night in the future cannot be rated", 422, {
      errorCode: "sleep.rating.future_night",
    });
  }

  const save = (await grantIdAllows(grantId, "manage", "measurements"))
    ? writeSleepRating
    : addSleepRating;
  const saved = await save({ userId: user.id, wakeDay: date, rating, tz });
  if (!saved) {
    return refuseReplacement({
      action: "sleep.rating.refused",
      userId: user.id,
      ipAddress: getClientIp(req),
    });
  }
  const { created, measuredAt } = saved;
  invalidateUserMeasurements(user.id);
  await afterMeasurementMutation(
    user.id,
    [{ type: SLEEP_RATING_TYPE, measuredAt }],
    { source: "manual" },
  );

  await auditLog("sleep.rating.save", {
    userId: user.id,
    ipAddress: getClientIp(req),
    details: { date, created },
  });
  annotate({
    action: { name: "sleep.rating.saved" },
    meta: { sleep_rating_created: created },
  });
  return apiSuccess({ date, rating }, created ? 201 : 200);
});
