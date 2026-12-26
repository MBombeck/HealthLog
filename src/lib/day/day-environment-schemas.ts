/**
 * The environment section's blocks of a day: the movement context and the
 * stored weather. Both are the record owner's only.
 */
import { z } from "zod/v4";

import {
  EUROPEAN_AIR_BANDS,
  US_AIR_BANDS,
} from "@/lib/environment/air-index-bands";
import { POLLEN_KINDS } from "@/lib/environment/day-flags";
import { isoDateTime } from "@/lib/validations/datetime";

/**
 * The day's movement context from Dawarich: daily values only, never
 * a coordinate or a place name. The record owner's only, like the
 * environment readings; a delegate never receives it.
 */
export const dayMovementSchema = z
  .object({
    source: z.literal("dawarich"),
    distance: z.object({
      unit: z
        .enum(["km", "mi"])
        .describe("Resolved from the account's unit preference."),
      total: z.number().nullable(),
      driving: z.number().nullable(),
      train: z.number().nullable(),
    }),
    placesVisited: z.number().int().nullable(),
    awayFromHomeMinutes: z
      .number()
      .int()
      .nullable()
      .describe("`null` means no coverage that day, not zero."),
    travel: z
      .object({
        isTravelDay: z.boolean(),
        countryCode: z.string().nullable(),
      })
      .nullable(),
    fetchedAt: isoDateTime(),
  })
  .meta({
    id: "DayMovement",
    description:
      "Distances to one decimal in `distance.unit`. Hide a null field; never show it as zero.",
  });

/**
 * The day's stored weather row (#2138): the daily values and the
 * notable-day flags, resolved on the server. Owner-only and gone with the
 * `environment` module, like the movement block.
 */
export const dayWeatherSchema = z
  .object({
    temperature: z.object({
      unit: z
        .enum(["celsius", "fahrenheit"])
        .describe("Resolved from the account's unit preference."),
      min: z.number().nullable(),
      max: z.number().nullable(),
    }),
    precipitation: z.object({
      unit: z.enum(["mm", "in"]),
      total: z.number().nullable(),
    }),
    pressureSwingHpa: z
      .number()
      .nullable()
      .describe("The day's pressure range (highest minus lowest hourly), hPa."),
    airQuality: z
      .object({
        european: z
          .object({ value: z.number(), band: z.enum(EUROPEAN_AIR_BANDS) })
          .nullable()
          .describe("European air quality index with its EEA level."),
        us: z
          .object({ value: z.number(), band: z.enum(US_AIR_BANDS) })
          .nullable()
          .describe("US air quality index with its EPA category."),
      })
      .optional()
      .describe(
        "The day's highest hourly value of both indices. Absent while air quality is off or the day was not covered.",
      ),
    flags: z
      .object({
        hotNight: z.boolean(),
        veryPoorAir: z.boolean(),
        highPollen: z
          .array(z.enum(POLLEN_KINDS))
          .describe("Pollen kinds at or above their high mark, display order."),
      })
      .describe(
        "The notable-day flags, one definition with the dashboard note. The air flags are false while air quality is off or the day was not covered.",
      ),
  })
  .meta({
    id: "DayWeather",
    description:
      "Values in the units given, temperature to one decimal. Hide a null field; never show it as zero.",
  });
