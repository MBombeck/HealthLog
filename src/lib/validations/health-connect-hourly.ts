/**
 * The hourly means of the Android sync's batch: heart rate, which Health
 * Connect aggregates itself, and SpO2 and respiratory rate, which the phone
 * folds before it sends them.
 */
import { z } from "zod/v4";

import { VALUE_RANGES } from "@/lib/measurements/value-ranges";

const zoneOffset = z.number().int().min(-64_800).max(64_800);

export const hcHourlyHeartRateSchema = z
  .object({
    metric: z.literal("HEART_RATE_BPM"),
    hour: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/)
      .meta({ description: "The local hour, `YYYY-MM-DDTHH`." }),
    zoneOffsetSeconds: zoneOffset,
    avg: z.number().min(0).max(1000),
    min: z.number().min(0).max(1000),
    max: z.number().min(0).max(1000),
  })
  .strict()
  .meta({ id: "HealthConnectHourlyHeartRate" });

/**
 * SpO2 of one local hour, before `rawDenseFrom`, computed on the phone from
 * the hour's readings (Health Connect has no SpO2 aggregate). Written as the
 * hourly row the nightly fold writes for raw readings of that age.
 */
export const hcHourlyOxygenSaturationSchema = z
  .object({
    metric: z.literal("OXYGEN_SATURATION_PCT"),
    hour: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/)
      .meta({ description: "The local hour, `YYYY-MM-DDTHH`." }),
    zoneOffsetSeconds: zoneOffset,
    avg: z.number().min(0).max(100).meta({
      description: "Mean of the hour's readings, in percent.",
    }),
    min: z.number().min(0).max(100),
    max: z.number().min(0).max(100),
  })
  .strict()
  .meta({ id: "HealthConnectHourlyOxygenSaturation" });

/** Breaths a minute the server takes, from the shared value ranges. */
const RESPIRATORY_RANGE = VALUE_RANGES.RESPIRATORY_RATE;

/**
 * Respiratory rate of one local hour, before `rawDenseFrom`, computed on the
 * phone as SpO2 is. The phone leaves out readings outside the range before it
 * averages: the server refuses them one by one when they arrive raw, and in a
 * mean it could no longer tell.
 */
export const hcHourlyRespiratoryRateSchema = z
  .object({
    metric: z.literal("RESPIRATORY_RATE_PER_MIN"),
    hour: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/)
      .meta({ description: "The local hour, `YYYY-MM-DDTHH`." }),
    zoneOffsetSeconds: zoneOffset,
    avg: z.number().min(RESPIRATORY_RANGE.min).max(RESPIRATORY_RANGE.max).meta({
      description:
        "Mean of the hour's readings, in breaths a minute. Readings outside the bounds here are left out before the mean, minimum and maximum are taken.",
    }),
    min: z.number().min(RESPIRATORY_RANGE.min).max(RESPIRATORY_RANGE.max),
    max: z.number().min(RESPIRATORY_RANGE.min).max(RESPIRATORY_RANGE.max),
  })
  .strict()
  .meta({ id: "HealthConnectHourlyRespiratoryRate" });
