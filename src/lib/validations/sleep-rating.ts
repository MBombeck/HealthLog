import { z } from "zod/v4";

import { SLEEP_RATING_MAX, SLEEP_RATING_MIN } from "@/lib/sleep/rating";
import { isCalendarDateKey } from "@/lib/tz/date-only";

/** A night's wake day, the key `GET /api/sleep/night?date=` answers for. */
export const sleepRatingDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")
  .refine(isCalendarDateKey, "date must be a real calendar date (YYYY-MM-DD)");

/** `PUT /api/sleep/rating`: rate one night, or rate it again. */
export const putSleepRatingSchema = z.object({
  date: sleepRatingDateSchema,
  rating: z.number().int().min(SLEEP_RATING_MIN).max(SLEEP_RATING_MAX),
});
