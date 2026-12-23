/**
 * The wire of `GET /api/screen-time`: the screen-time days the breakdown on
 * `/insights/screen-time` reads. The day figures themselves are the
 * SCREEN_TIME, SCREEN_TIME_EVENING and PHONE_UNLOCKS measurements and are
 * also served by the measurement reads; this adds what the minutes went to.
 */
import { z } from "zod/v4";

import { SCREEN_TIME_CATEGORIES } from "@/lib/screen-time/categories";

/** Days a read covers at most. */
export const SCREEN_TIME_MAX_DAYS = 90;

export const screenTimeQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(SCREEN_TIME_MAX_DAYS)
    .default(7)
    .meta({
      description:
        "How many local days back from today, today included. Default 7.",
    }),
});

const minutes = z.number().int().nonnegative();

export const screenTimeAppSchema = z
  .object({
    package: z.string(),
    label: z.string().nullable(),
    category: z.enum(SCREEN_TIME_CATEGORIES),
    minutes,
  })
  .meta({ id: "ScreenTimeApp" });

export const screenTimeDaySchema = z
  .object({
    day: z.string().meta({ description: "The local day, `YYYY-MM-DD`." }),
    partial: z.boolean().meta({
      description: "True while the day is still running on the phone.",
    }),
    totalMinutes: minutes.nullable(),
    eveningMinutes: minutes.nullable().meta({
      description: "Minutes from 21:00 local time to midnight.",
    }),
    unlocks: minutes.nullable(),
    categories: z.partialRecord(z.enum(SCREEN_TIME_CATEGORIES), minutes),
    apps: z.array(screenTimeAppSchema).nullable().meta({
      description:
        "Per-app minutes, largest first. Null when the phone's app switch is off, and always null for someone reading a shared record.",
    }),
  })
  .meta({ id: "ScreenTimeDay" });

export const screenTimeResponseSchema = z
  .object({
    days: z.array(screenTimeDaySchema).meta({
      description: "Days with screen time, oldest first.",
    }),
  })
  .meta({ id: "ScreenTimeResponse" });

export type ScreenTimeResponse = z.infer<typeof screenTimeResponseSchema>;
export type ScreenTimeDayDto = z.infer<typeof screenTimeDaySchema>;
