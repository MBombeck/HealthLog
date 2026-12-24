import { z } from "zod/v4";

/**
 * #1809 — the first day of a week bucket, as an ISO weekday (1 = Monday,
 * 6 = Saturday, 7 = Sunday): the record's `weekStartDay`. A client folds,
 * selects and labels weeks on the same day.
 */
export const weekStartDaySchema = z
  .number()
  .int()
  .min(1)
  .max(7)
  .describe(
    "#1809 — the first day of every week in this answer, as an ISO weekday (1 = Monday, 6 = Saturday, 7 = Sunday): the record's `weekStartDay`. Fold, select and label weeks on the same day.",
  );
