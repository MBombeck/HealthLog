/**
 * The person's own metrics in `GET /api/day/{date}` and as value lines of
 * `GET /api/timeline`. Server and OpenAPI side only, like
 * `./wire-schemas.ts`, which places them in the two responses.
 */
import { z } from "zod/v4";

import { dateKeySchema } from "./date-key-schema";
import { timelineDirection } from "./timeline-direction-schema";

const metricFields = {
  metricId: z.string(),
  name: z.string().describe("The person's own name for the metric."),
  unit: z.string().describe("The person's own unit, as free text."),
  decimals: z
    .number()
    .int()
    .nullable()
    .describe("Decimal places the person fixed; null shows up to three."),
};

export const dayCustomMetric = z
  .object({
    ...metricFields,
    value: z.number().describe("The mean of the day's entries."),
    count: z.number().int().min(1).describe("The entries behind it."),
    band: z
      .object({
        lo: z.number(),
        hi: z.number(),
        n: z.number().int().nonnegative(),
      })
      .nullable()
      .describe(
        "The person's own usual range over the 30 days before this day, from their daily means. Null with too little history.",
      ),
  })
  .meta({ id: "DayCustomMetric" });

export const timelineCustomMetricOption = z
  .object({
    key: z.string().describe("`metric:<metricId>`, to name in `values`."),
    ...metricFields,
  })
  .meta({ id: "TimelineCustomMetricOption" });

export const timelineCustomMetricSeries = timelineCustomMetricOption
  .extend({
    direction: timelineDirection,
    points: z
      .array(
        z.object({
          t: dateKeySchema.describe("The bucket's first day."),
          mean: z.number(),
          count: z.number().int().min(1).describe("Entries behind the mean."),
        }),
      )
      .describe(
        "Buckets of the response's `bucket` with at least one entry, oldest first. A bucket without one is absent.",
      ),
  })
  .meta({ id: "TimelineCustomMetricSeries" });
