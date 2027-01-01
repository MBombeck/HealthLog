/**
 * `GET /api/timeline/usual-range`: the person's own usual range behind one
 * value line. Server and OpenAPI side only, like `./wire-schemas.ts`.
 */
import { z } from "zod/v4";

import { dateKeySchema } from "./date-key-schema";

export const timelineUsualRangeQuerySchema = z.object({
  value: z
    .string()
    .min(1)
    .describe("One value series, named as in `values` of `GET /api/timeline`."),
  date: dateKeySchema.describe(
    "The day the held point opens (its `t`, or today while that lies ahead), in the record's own time zone. The range then is the one the day view shows there.",
  ),
});

export const timelineUsualRangeResponseSchema = z
  .object({
    key: z.string(),
    band: z
      .object({
        lo: z.number(),
        hi: z.number(),
        n: z.number().int().describe("Measured days behind the range."),
      })
      .nullable()
      .describe(
        "The usual range of the thirty days before `date`, in the series' unit: the `band` the day view shows beside this value on `date`. Null under seven measured days and for a series the day view gives no range (sleep, mood, a symptom, a lab marker, what a sleep apnea device reports).",
      ),
  })
  .meta({ id: "TimelineUsualRange" });
