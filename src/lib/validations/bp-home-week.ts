/**
 * The home blood pressure week on the wire (`/api/measurements/
 * blood-pressure/home-week`), shared by the routes and the OpenAPI registry.
 *
 * Optional fields are left out when there is nothing to say; they are never
 * null, so an app reads "absent" as the one form of "not yet".
 */
import { z } from "zod/v4";

import {
  BP_WEEK_REASONS,
  BP_WEEK_SLOT_STATES,
  BP_WEEK_SLOTS,
  BP_WEEK_STATUSES,
} from "@/lib/bp-home-week/rule";

export const BP_WEEK_MORNING_HOURS = { min: 4, max: 11 } as const;
export const BP_WEEK_EVENING_HOURS = { min: 18, max: 23 } as const;

export const bpHomeWeekStartSchema = z
  .object({
    startDay: z.enum(["today", "tomorrow"]).meta({
      description:
        "Day 1, in the record's time zone. A day changes at 04:00 like the windows, so at 01:00 today is still the day before and its evening is running. Day 1 never counts, so an evening start is fine.",
    }),
    morningHour: z
      .number()
      .int()
      .min(BP_WEEK_MORNING_HOURS.min)
      .max(BP_WEEK_MORNING_HOURS.max)
      .meta({
        description:
          "Local hour of the morning reminder. It sets the reminder only; which readings count is decided by the morning window, 04:00 to 11:59.",
      }),
    eveningHour: z
      .number()
      .int()
      .min(BP_WEEK_EVENING_HOURS.min)
      .max(BP_WEEK_EVENING_HOURS.max)
      .meta({
        description:
          "Local hour of the evening reminder. The evening window is 18:00 to 03:59.",
      }),
    reminders: z.boolean(),
  })
  .meta({ id: "BpHomeWeekStart" });
export type BpHomeWeekStart = z.infer<typeof bpHomeWeekStartSchema>;

const dayKey = z.string().meta({ description: "`YYYY-MM-DD`" });

const readingSchema = z
  .object({
    measurementId: z.string().meta({ description: "The systolic row's id." }),
    at: z.string().meta({ description: "ISO 8601, UTC." }),
    systolic: z.number().int(),
    diastolic: z.number().int(),
    pulse: z.number().int().optional(),
    counted: z.boolean().meta({ description: "Part of the means." }),
    reason: z.enum(BP_WEEK_REASONS).optional().meta({
      description:
        "Why the reading does not count, first match in this order: cuffless (taken by a watch, band or ring; never a reading typed in by hand, and any other deviceType, `unknown` and `other` included, is taken for a cuff), duplicate (another source is used for this window), day_one, too_close (between the pair, under 45 s after its first), extra (after the pair), outside_pair (before the pair, or left without a second). Absent on a counting reading, and on one still waiting for its second.",
    }),
  })
  .meta({ id: "BpHomeWeekReading" });

const slotSchema = z
  .object({
    state: z.enum(BP_WEEK_SLOT_STATES).meta({
      description:
        "upcoming (not begun), open (running, nothing waiting), one (a reading waits for its second, for ten minutes), complete (the pair is there), missed (over without a pair; a late reading can still complete it).",
    }),
    readings: z.array(readingSchema).meta({
      description:
        "Oldest first, at most 20, the counting pair always among them.",
    }),
  })
  .meta({ id: "BpHomeWeekSlot" });

const meanSchema = z
  .object({
    count: z.number().int(),
    systolic: z.number().int().optional(),
    diastolic: z.number().int().optional(),
  })
  .meta({ id: "BpHomeWeekMean" });

export const bpHomeWeekSummarySchema = z
  .object({
    overall: meanSchema,
    morning: meanSchema,
    evening: meanSchema,
    pulse: z.number().int().optional().meta({
      description:
        "Beats per minute; only beside the overall mean, from 12 counting readings with a pulse.",
    }),
    minReadings: z.number().int(),
    minPartReadings: z.number().int(),
    reference: z
      .object({
        systolic: z.number().int(),
        diastolic: z.number().int(),
        citationId: z.string(),
      })
      .optional()
      .meta({
        description:
          "The threshold the cited paper names for home readings of adults, shown beside the mean; the paper puts it level with 140/90 mmHg at the doctor's office. The server compares nothing with it. Absent without an overall mean, under 18 and during a pregnancy.",
      }),
  })
  .meta({
    id: "BpHomeWeekSummary",
    description:
      "Whole mmHg. A part carries its mean from minPartReadings on, overall once both parts do. No overall.systolic means not enough readings yet.",
  });

export const bpHomeWeekProgressSchema = z
  .object({
    countedReadings: z.number().int(),
    plannedReadings: z.number().int(),
  })
  .meta({ id: "BpHomeWeekProgress" });

export const bpHomeWeekSchema = z
  .object({
    id: z.string(),
    status: z.enum(BP_WEEK_STATUSES).meta({
      description:
        "active from the start on, a planned week included; completed once the last evening's pair is there, at 04:00 after day 7 at the latest. A week stays completed once a newer one has been started.",
    }),
    plannedDays: z.number().int(),
    startDay: dayKey,
    endDay: dayKey,
    dayIndexToday: z.number().int().optional().meta({
      description:
        "1 to 7, changing at 04:00, so it stays 7 through the night after day 7. Absent before the start and once the week is over.",
    }),
    timeZone: z.string().meta({
      description:
        "IANA zone, taken from the profile when the week started: the clock of every reading that carries no zone of its own, until the profile moves to another zone; from then on such a reading is read in the zone the profile was set to when it was taken, whenever it arrives. Slot states, dayIndexToday, the end of the week and the reminders follow the zone the profile is set to now.",
    }),
    morningHour: z.number().int(),
    eveningHour: z.number().int(),
    reminders: z.boolean(),
    days: z.array(
      z
        .object({
          day: dayKey,
          dayIndex: z.number().int(),
          morning: slotSchema,
          evening: slotSchema,
        })
        .meta({ id: "BpHomeWeekDay" }),
    ),
    progress: bpHomeWeekProgressSchema,
    summary: bpHomeWeekSummarySchema,
    nextStep: z
      .object({
        kind: z.literal("second_reading"),
        slot: z.enum(BP_WEEK_SLOTS),
        after: z.string(),
        until: z.string(),
      })
      .optional()
      .meta({
        description:
          "Present exactly while a window waits for its second reading: after is a minute past the first, until ten minutes past it or the window's end.",
      }),
  })
  .meta({ id: "BpHomeWeek" });

export const bpHomeWeekResponseSchema = z
  .object({ week: bpHomeWeekSchema.nullable() })
  .meta({ id: "BpHomeWeekResponse" });
