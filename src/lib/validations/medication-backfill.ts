/**
 * The range of `GET` / `POST /api/medications/{id}/intake/backfill`: two
 * local calendar days of the record owner, `YYYY-MM-DD`, first and last day
 * inclusive. Whether the range is in order, ends by today and spans at most
 * `BACKFILL_MAX_DAYS` days is a question about the owner's today, answered
 * by `backfillRangeRefusal` once the zone is known.
 */
import { z } from "zod/v4";

import { isCalendarDateKey } from "@/lib/tz/date-only";

const dayKey = z.string().refine(isCalendarDateKey, {
  message: "Expected a calendar date YYYY-MM-DD",
});

export const medicationBackfillRangeSchema = z
  .object({
    from: dayKey.describe("First local day of the range, `YYYY-MM-DD`."),
    to: dayKey.describe(
      "Last local day of the range, `YYYY-MM-DD`, inclusive; not after today, at most 90 days after `from`.",
    ),
  })
  .strict()
  .meta({ id: "MedicationBackfillRange" });

export type MedicationBackfillRange = z.output<
  typeof medicationBackfillRangeSchema
>;
