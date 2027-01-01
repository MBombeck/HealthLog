/**
 * `GET /api/timeline/compare`: the values in the four weeks before and after
 * one day of the timeline. Server and OpenAPI side only, like
 * `./wire-schemas.ts`.
 */
import { z } from "zod/v4";

import {
  TIMELINE_COMPARE_DAYS,
  TIMELINE_COMPARE_MIN_DAYS,
  TIMELINE_LANE_KEYS,
} from "./contract";
import { dateKeySchema } from "./date-key-schema";
import { timelineItem } from "./wire-schemas";

export const timelineCompareQuerySchema = z.object({
  date: dateKeySchema.describe(
    "The entry's day, in the record's own time zone: the first day of the time after. Not after today.",
  ),
  values: z
    .string()
    .optional()
    .describe(
      "The value series to compare, named as in `values` of `GET /api/timeline`. Lab markers are single readings and are left out.",
    ),
});

const compareSide = z.object({
  mean: z
    .number()
    .nullable()
    .describe(
      `The mean of the side's day values, each measured day weighing one. Null on both sides when either has fewer than ${TIMELINE_COMPARE_MIN_DAYS} measured days.`,
    ),
  days: z.number().int().min(0).describe("Days with a value on this side."),
});

const compareValue = z
  .object({
    key: z.string().describe("The series, as named in `values`."),
    unit: z.string().nullable(),
    before: compareSide,
    after: compareSide,
    change: z
      .enum(["up", "down", "same"])
      .nullable()
      .describe(
        "Which way the mean moved, or `same` when the difference is within what this value does from day to day. A direction, never a judgement and never a cause. Null without both means.",
      ),
  })
  .meta({ id: "TimelineCompareValue" });

export const timelineCompareResponseSchema = z
  .object({
    date: dateKeySchema,
    before: z.object({ from: dateKeySchema, to: dateKeySchema }),
    after: z.object({
      from: dateKeySchema,
      to: dateKeySchema.describe(
        `The last day counted: today while the ${TIMELINE_COMPARE_DAYS} days are not over yet.`,
      ),
      complete: z
        .boolean()
        .describe(
          `Whether all ${TIMELINE_COMPARE_DAYS} days have passed. While false, clients say up to when the time after reaches.`,
        ),
    }),
    values: z
      .array(compareValue)
      .describe(
        "In the order asked. A series the caller may not see or the record does not have is left out.",
      ),
    lanes: z
      .array(
        z.object({
          key: z.enum(TIMELINE_LANE_KEYS),
          items: z.array(timelineItem),
        }),
      )
      .describe(
        "What else began or ended between `before.from` and `after.to`: life events, conditions, medications, vaccinations, visits and pregnancies. Shaped as the timeline's `lanes`; a medication comes with all of its items. The compared entry itself is among them.",
      ),
    effectMedicationIds: z
      .array(z.string())
      .describe(
        "Of the medications with an entry on `date` (an item's `group`), those that have an effect view (`hasEffectTarget` on the medication): only these get a way there.",
      ),
  })
  .meta({ id: "TimelineCompare" });
