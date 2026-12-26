/**
 * The wire of the Android Health Connect sync (`/api/health-connect/*`).
 *
 * The app reads Health Connect and serialises; it never translates. A spot
 * reading's `fields` carry the column names and units of the Health Connect
 * export (`INSTANT_SPECS` in `@/lib/import/health-connect/mapper`): grams,
 * mmHg, mmol/L, °C, the integer codes. The server builds an export-shaped row
 * from them and maps it with the same function the export import uses, so the
 * two cannot drift apart.
 *
 * The batch envelope parses every item as `unknown` and each item on its own
 * afterwards (`parseHealthConnectRecord`), so one malformed record answers
 * `rejected` at its index instead of refusing the batch around it.
 */
import { z } from "zod/v4";

import { isoDateTime } from "@/lib/validations/datetime";
import {
  hcHourlyHeartRateSchema,
  hcHourlyOxygenSaturationSchema,
  hcHourlyRespiratoryRateSchema,
} from "@/lib/validations/health-connect-hourly";
import { hcScreenTimeDaySchema } from "@/lib/validations/screen-time-sync";
import { dayTotalReplacesSchema } from "@/lib/validations/day-total-replaces";
import { mealReplacesSchema } from "@/lib/validations/nutrition-meals";
import { hcDay, hcInstant } from "@/lib/validations/health-connect-values";
import { plainText } from "@/lib/validations/plain-text";
import { hcWorkoutDetailFields } from "@/lib/validations/health-connect-workout-detail";

/** Items per batch, over records, aggregates and deletes together. */
export const HC_SYNC_MAX_ITEMS = 500;
/**
 * Samples per batch, over every record in it: heart-rate samples, and a
 * session's heart-rate curve and route points.
 */
export const HC_SYNC_MAX_SAMPLES = 5000;
/** Body ceiling of a batch. */
export const HC_SYNC_MAX_BYTES = 4 * 1024 * 1024;
/** The largest `ExerciseSessionRecord` exercise type code accepted. */
export const HC_MAX_EXERCISE_TYPE_CODE = 10_000;

/** The one-time pairing code: `hcp_` and 32 lowercase hex characters. */
export const HC_PAIRING_CODE_PATTERN = /^hcp_[0-9a-f]{32}$/;

/** A Health Connect record id (`metadata.id`), a UUID. */
const HC_UUID =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Lowercased, because the export spells its UUIDs from the raw bytes in
 * lowercase and the two must meet on the same `hc:<uuid>` row.
 */
export const hcRecordId = z
  .string()
  .regex(HC_UUID)
  .transform((v) => v.toLowerCase())
  .meta({
    description:
      "The record's Health Connect `metadata.id`, a UUID. Matched case-insensitively.",
  });

/** The well-formed record ids of a list, in their stored spelling. */
export function validHcRecordIds(raw: readonly unknown[]): Set<string> {
  return new Set(raw.flatMap((id) => hcRecordId.safeParse(id).data ?? []));
}

/** A zone offset in seconds, as Health Connect's `ZoneOffset.totalSeconds`. */
const zoneOffset = z.number().int().min(-64_800).max(64_800);

/** The spot-reading record types, each with the export table it mirrors. */
export const HC_INSTANT_RECORD_TABLES = {
  WeightRecord: "weight_record_table",
  BodyFatRecord: "body_fat_record_table",
  LeanBodyMassRecord: "lean_body_mass_record_table",
  BloodPressureRecord: "blood_pressure_record_table",
  RestingHeartRateRecord: "resting_heart_rate_record_table",
  HeartRateVariabilityRmssdRecord: "heart_rate_variability_rmssd_record_table",
  OxygenSaturationRecord: "oxygen_saturation_record_table",
  RespiratoryRateRecord: "respiratory_rate_record_table",
  BloodGlucoseRecord: "blood_glucose_record_table",
  BodyTemperatureRecord: "body_temperature_record_table",
  Vo2MaxRecord: "vo2_max_record_table",
  BodyWaterMassRecord: "body_water_mass_record_table",
  BoneMassRecord: "bone_mass_record_table",
} as const;

export type HcInstantRecordType = keyof typeof HC_INSTANT_RECORD_TABLES;

/**
 * The menstruation record types. They become cycle day-logs and are taken
 * only while the account's cycle module is on.
 */
export const HC_CYCLE_RECORD_TYPES = [
  "MenstruationFlowRecord",
  "MenstruationPeriodRecord",
  "IntermenstrualBleedingRecord",
  "BasalBodyTemperatureRecord",
  "OvulationTestRecord",
  "CervicalMucusRecord",
  "SexualActivityRecord",
] as const;

/**
 * The cycle records that fill one field of a day-log rather than its flow.
 * Each owns its field on its day; a delete takes back that field alone.
 */
export const HC_CYCLE_DETAIL_RECORD_TYPES = [
  "IntermenstrualBleedingRecord",
  "BasalBodyTemperatureRecord",
  "OvulationTestRecord",
  "CervicalMucusRecord",
  "SexualActivityRecord",
] as const;

/** Every record type the batch accepts, in the order `state` lists them. */
export const HC_SYNC_RECORD_TYPES = [
  ...(Object.keys(HC_INSTANT_RECORD_TABLES) as HcInstantRecordType[]),
  "HeartRateRecord",
  "SleepSessionRecord",
  "ExerciseSessionRecord",
  "NutritionRecord",
  ...HC_CYCLE_RECORD_TYPES,
  "MindfulnessSessionRecord",
  "SkinTemperatureRecord",
  "HeightRecord",
] as const;

export type HcSyncRecordType = (typeof HC_SYNC_RECORD_TYPES)[number];

/** Day-total aggregate metrics, from `aggregateGroupByPeriod`. */
export const HC_DAILY_METRICS = [
  "STEPS_COUNT_TOTAL",
  "ACTIVE_CALORIES_TOTAL",
  "DISTANCE_TOTAL",
  "HYDRATION_VOLUME_TOTAL",
  "FLOORS_CLIMBED_TOTAL",
  "BASAL_CALORIES_TOTAL",
  "WHEELCHAIR_PUSHES_COUNT_TOTAL",
] as const;

const recordBase = {
  id: hcRecordId,
  package: plainText()
    .min(1)
    .max(255)
    .optional()
    .meta({ description: "`metadata.dataOrigin.packageName`." }),
  deviceType: z.number().int().min(0).max(64).optional().meta({
    description: "`metadata.device.type` (Health Connect `Device.TYPE_*`).",
  }),
  device: z
    .object({
      manufacturer: plainText().max(64).optional(),
      model: plainText().max(64).optional(),
    })
    .strict()
    .optional()
    .meta({
      description:
        "`metadata.device`: who made the device that took the reading, and its model. Sent only when `state` lists the `record-origin` capability. Stored with the package as the row's origin.",
    }),
  lastModified: isoDateTime().optional(),
  recordingMethod: z.number().int().min(0).max(3).optional().meta({
    description:
      "`metadata.recordingMethod`: 1 recorded during a session the person started, 2 taken by a device on its own, 3 typed in by hand, 0 unknown. Sent only when `state` lists the `record-detail` capability. Stored on the reading and shown beside its origin.",
  }),
};

/** A title and a note an app wrote on a session (`record-detail`). */
const sessionText = {
  title: z.string().max(400).nullable().optional().meta({
    description:
      "The session's title. Sent only when `state` lists `record-detail`. Stored encrypted.",
  }),
  notes: z.string().max(4000).nullable().optional().meta({
    description:
      "The session's note. Sent only when `state` lists `record-detail`. Stored encrypted.",
  }),
};

/** One export column value: a number, or a TEXT column holding an integer. */
const fieldValue = z.union([z.number(), z.string().max(64), z.null()]);

export const hcInstantRecordSchema = z
  .object({
    ...recordBase,
    type: z.enum(
      Object.keys(HC_INSTANT_RECORD_TABLES) as [
        HcInstantRecordType,
        ...HcInstantRecordType[],
      ],
    ),
    time: hcInstant(),
    zoneOffsetSeconds: zoneOffset.optional(),
    fields: z
      .record(z.string().min(1).max(64), fieldValue)
      .refine((v) => Object.keys(v).length <= 16, {
        message: "At most 16 fields",
      })
      .meta({
        description:
          "The record's values under the Health Connect export's column names and units: `weight` and `mass` in grams, `percentage` 0–100, `systolic`/`diastolic` mmHg, `beats_per_minute`, `heart_rate_variability_millis`, `rate`, `level` mmol/L with `relation_to_meal` (int), `temperature` °C, `vo2_milliliters_per_minute_kilogram`, `body_water_mass` in grams (and `mass` in grams for bone mass). Unknown fields are ignored.",
      }),
  })
  .strict()
  .meta({ id: "HealthConnectInstantRecord" });

const interval = {
  start: hcInstant(),
  end: hcInstant(),
  startZoneOffsetSeconds: zoneOffset.optional(),
  endZoneOffsetSeconds: zoneOffset.optional(),
};

export const hcHeartRateRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("HeartRateRecord"),
    ...interval,
    samples: z
      .array(
        z
          .object({
            time: hcInstant(),
            bpm: z.number().min(0).max(1000),
          })
          .strict(),
      )
      .max(HC_SYNC_MAX_SAMPLES),
  })
  .strict()
  .meta({ id: "HealthConnectHeartRateRecord" });

export const hcSleepRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("SleepSessionRecord"),
    ...interval,
    ...sessionText,
    stages: z
      .array(
        z
          .object({
            start: hcInstant(),
            end: hcInstant(),
            stage: z
              .number()
              .int()
              .min(0)
              .max(64)
              .meta({ description: "`SleepSessionRecord.STAGE_TYPE_*`." }),
          })
          .strict(),
      )
      .max(500)
      .default([]),
  })
  .strict()
  .meta({ id: "HealthConnectSleepSessionRecord" });

export const hcExerciseRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("ExerciseSessionRecord"),
    ...interval,
    ...sessionText,
    exerciseType: z
      .number()
      .int()
      .min(0)
      .max(HC_MAX_EXERCISE_TYPE_CODE)
      .meta({ description: "`ExerciseSessionRecord.EXERCISE_TYPE_*`." }),
    ...hcWorkoutDetailFields,
  })
  .strict()
  .meta({ id: "HealthConnectExerciseSessionRecord" });

/**
 * A logged meal or food (#1116). Becomes a meal entry; the day's nutrient
 * totals are then derived from the meals, as for the export import
 * (`@/lib/nutrition/meals/day-totals`).
 */
export const hcNutritionRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("NutritionRecord"),
    ...interval,
    name: z.string().max(400).nullable().optional().meta({
      description: "`NutritionRecord.name`.",
    }),
    mealType: z.number().int().min(0).max(64).optional().meta({
      description: "`NutritionRecord.mealType` (`MealType.MEAL_TYPE_*`).",
    }),
    fields: z
      .record(z.string().min(1).max(64), fieldValue)
      .refine((v) => Object.keys(v).length <= 64, {
        message: "At most 64 fields",
      })
      .meta({
        description:
          "The record's nutrients under the Health Connect export's column names and units: `energy` in small calories (`Energy.inCalories`), every mass in grams (`protein`, `total_carbohydrate`, `total_fat`, `saturated_fat`, `monounsaturated_fat`, `polyunsaturated_fat`, `sugar`, `dietary_fiber`, `cholesterol`, `sodium`, `potassium`, `caffeine`, `trans_fat`, `unsaturated_fat`, `chloride`, `folic_acid`, the vitamins and minerals by their snake_case names) and `energy_from_fat` in small calories. Unknown fields are ignored.",
      }),
    // Sent only when `state` lists the `meal-replaces` capability.
    replaces: mealReplacesSchema.optional(),
  })
  .strict()
  .meta({ id: "HealthConnectNutritionRecord" });

export const hcMenstruationFlowRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("MenstruationFlowRecord"),
    time: hcInstant(),
    zoneOffsetSeconds: zoneOffset.optional().meta({
      description:
        "The record's zone offset; the local day is read in it. Without it the account's time zone decides.",
    }),
    flow: z.number().int().min(0).max(3).meta({
      description:
        "`MenstruationFlowRecord.flow`: 1 light, 2 medium, 3 heavy, 0 unknown (stored as light).",
    }),
  })
  .strict()
  .meta({ id: "HealthConnectMenstruationFlowRecord" });

export const hcMenstruationPeriodRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("MenstruationPeriodRecord"),
    ...interval,
  })
  .strict()
  .meta({
    id: "HealthConnectMenstruationPeriodRecord",
    description:
      "Every local day the period covers, at most 15, becomes a light-flow day unless a flow record names that day.",
  });

export const hcMindfulnessRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("MindfulnessSessionRecord"),
    ...interval,
    ...sessionText,
  })
  .strict()
  .meta({
    id: "HealthConnectMindfulnessSessionRecord",
    description: "The session's length becomes mindful minutes.",
  });

/** A spot record on one local day: an instant and its zone offset. */
const cycleInstant = {
  time: hcInstant(),
  zoneOffsetSeconds: zoneOffset.optional().meta({
    description:
      "The record's zone offset; the local day is read in it. Without it the account's time zone decides.",
  }),
};

export const hcIntermenstrualBleedingRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("IntermenstrualBleedingRecord"),
    ...cycleInstant,
  })
  .strict()
  .meta({
    id: "HealthConnectIntermenstrualBleedingRecord",
    description: "Marks the day's spotting outside a period.",
  });

export const hcBasalBodyTemperatureRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("BasalBodyTemperatureRecord"),
    ...cycleInstant,
    temperature: z.number().min(30).max(45).meta({
      description: "`BasalBodyTemperatureRecord.temperature` in °C.",
    }),
  })
  .strict()
  .meta({ id: "HealthConnectBasalBodyTemperatureRecord" });

export const hcOvulationTestRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("OvulationTestRecord"),
    ...cycleInstant,
    result: z.number().int().min(0).max(3).meta({
      description:
        "`OvulationTestRecord.result`: 1 positive (LH surge), 2 high (estrogen surge), 3 negative, 0 inconclusive.",
    }),
  })
  .strict()
  .meta({ id: "HealthConnectOvulationTestRecord" });

export const hcCervicalMucusRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("CervicalMucusRecord"),
    ...cycleInstant,
    appearance: z.number().int().min(0).max(64).meta({
      description:
        "`CervicalMucusRecord.appearance`: 1 dry, 2 sticky, 3 creamy, 4 watery, 5 egg white. 0 unknown and 6 unusual have no counterpart and are answered `skipped`, reason `no_value`.",
    }),
  })
  .strict()
  .meta({ id: "HealthConnectCervicalMucusRecord" });

export const hcSexualActivityRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("SexualActivityRecord"),
    ...cycleInstant,
    protectionUsed: z.number().int().min(0).max(2).meta({
      description:
        "`SexualActivityRecord.protectionUsed`: 1 protected, 2 unprotected, 0 unknown.",
    }),
  })
  .strict()
  .meta({
    id: "HealthConnectSexualActivityRecord",
    description:
      "Stored under the account's sensitive-category encryption, as every sexual-activity entry.",
  });

/**
 * A skin-temperature session (`FEATURE_SKIN_TEMPERATURE`): the deviations a
 * wearable measured from its own baseline over a night. Their mean becomes
 * the night's `BODY_TEMPERATURE_DEVIATION` at the session's end.
 */
export const hcSkinTemperatureRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("SkinTemperatureRecord"),
    ...interval,
    deltas: z
      .array(
        z
          .object({
            time: hcInstant(),
            delta: z.number().min(-10).max(10).meta({
              description: "`SkinTemperatureRecord.Delta.delta` in °C.",
            }),
          })
          .strict(),
      )
      .max(HC_SYNC_MAX_SAMPLES),
  })
  .strict()
  .meta({ id: "HealthConnectSkinTemperatureRecord" });

/**
 * A height (`HeightRecord.height` in metres). It fills the profile's height
 * when the profile has none; a height already set is never overwritten.
 */
export const hcHeightRecordSchema = z
  .object({
    ...recordBase,
    type: z.literal("HeightRecord"),
    time: hcInstant(),
    zoneOffsetSeconds: zoneOffset.optional(),
    height: z.number().min(0).max(3).meta({
      description: "`HeightRecord.height` in metres.",
    }),
  })
  .strict()
  .meta({ id: "HealthConnectHeightRecord" });

export const hcRecordSchema = z
  .discriminatedUnion("type", [
    hcInstantRecordSchema,
    hcHeartRateRecordSchema,
    hcSleepRecordSchema,
    hcExerciseRecordSchema,
    hcNutritionRecordSchema,
    hcMenstruationFlowRecordSchema,
    hcMenstruationPeriodRecordSchema,
    hcMindfulnessRecordSchema,
    hcIntermenstrualBleedingRecordSchema,
    hcBasalBodyTemperatureRecordSchema,
    hcOvulationTestRecordSchema,
    hcCervicalMucusRecordSchema,
    hcSexualActivityRecordSchema,
    hcSkinTemperatureRecordSchema,
    hcHeightRecordSchema,
  ])
  .meta({ id: "HealthConnectRecord" });

export type HcRecord = z.infer<typeof hcRecordSchema>;
export type HcInstantRecord = z.infer<typeof hcInstantRecordSchema>;
export type HcCycleRecord = z.infer<
  | typeof hcMenstruationFlowRecordSchema
  | typeof hcMenstruationPeriodRecordSchema
>;
export type HcCycleDetailRecord = Extract<
  HcRecord,
  { type: (typeof HC_CYCLE_DETAIL_RECORD_TYPES)[number] }
>;

export const hcDailyAggregateSchema = z
  .object({
    metric: z.enum(HC_DAILY_METRICS),
    day: hcDay().meta({
      description: "The local calendar day the total covers, `YYYY-MM-DD`.",
    }),
    value: z.number().min(0).meta({
      description:
        "Steps, floors climbed and wheelchair pushes as a count, active and basal energy in small calories (`Energy.inCalories`), distance in metres, hydration in litres (`Volume.inLiters`). A hydration total of 0 removes the day's Health Connect water figure; so does a 0 of any other metric that carries `replaces`, while without it a 0 is stored as a total of 0.",
    }),
    computedAt: hcInstant().optional().meta({
      description:
        "When the phone computed the total. A total computed earlier than the stored one is answered `skipped`, reason `stale`, and one sent again unchanged takes the later time. A time more than five minutes ahead of the server's clock counts as the moment it arrives.",
    }),
    // Sent only when `state` lists the `day-total-replaces` capability.
    replaces: dayTotalReplacesSchema.optional(),
  })
  .strict()
  .meta({ id: "HealthConnectDailyAggregate" });

export const hcAggregateSchema = z
  .discriminatedUnion("metric", [
    hcDailyAggregateSchema.extend({ metric: z.literal("STEPS_COUNT_TOTAL") }),
    hcDailyAggregateSchema.extend({
      metric: z.literal("ACTIVE_CALORIES_TOTAL"),
    }),
    hcDailyAggregateSchema.extend({ metric: z.literal("DISTANCE_TOTAL") }),
    hcDailyAggregateSchema.extend({
      metric: z.literal("HYDRATION_VOLUME_TOTAL"),
    }),
    hcDailyAggregateSchema.extend({
      metric: z.literal("FLOORS_CLIMBED_TOTAL"),
    }),
    hcDailyAggregateSchema.extend({
      metric: z.literal("BASAL_CALORIES_TOTAL"),
    }),
    hcDailyAggregateSchema.extend({
      metric: z.literal("WHEELCHAIR_PUSHES_COUNT_TOTAL"),
    }),
    hcHourlyHeartRateSchema,
    hcHourlyOxygenSaturationSchema,
    hcHourlyRespiratoryRateSchema,
    hcScreenTimeDaySchema,
  ])
  .meta({ id: "HealthConnectAggregate" });

export type HcAggregate = z.infer<typeof hcAggregateSchema>;

/** The envelope the route parses; items are checked one by one after it. */
export const hcBatchEnvelopeSchema = z
  .object({
    phase: z.enum(["live", "backfill"]),
    records: z.array(z.unknown()).default([]),
    aggregates: z.array(z.unknown()).default([]),
    deletes: z.array(z.unknown()).default([]),
  })
  .strict();

/** The same body as documented: every item in its full shape. */
export const hcBatchRequestSchema = z
  .object({
    phase: z.enum(["live", "backfill"]).meta({
      description:
        "`live` for change-token reads, `backfill` for the first import. Only `live` moves the device's delivery stamps the stall rule reads.",
    }),
    records: z.array(hcRecordSchema).max(HC_SYNC_MAX_ITEMS).optional(),
    aggregates: z.array(hcAggregateSchema).max(HC_SYNC_MAX_ITEMS).optional(),
    deletes: z.array(hcRecordId).max(HC_SYNC_MAX_ITEMS).optional().meta({
      description:
        "Record ids Health Connect reported deleted. Each removes the rows that record became (a spot reading, a heart-rate series, a sleep session's stages, a skin-temperature night, a workout, a meal, the cycle days of a flow or period record, the field a cycle-detail record filled). A height taken into the profile stays.",
    }),
  })
  .strict()
  .meta({
    id: "HealthConnectBatchRequest",
    description: `At most ${HC_SYNC_MAX_ITEMS} items over records, aggregates and deletes together, ${HC_SYNC_MAX_SAMPLES} samples (heart-rate samples, and a session's curve and route points together), and ${HC_SYNC_MAX_BYTES} bytes.`,
  });

export const HC_ITEM_STATUSES = [
  "inserted",
  "updated",
  "unchanged",
  "skipped",
  "rejected",
  "deleted",
  "not_found",
] as const;

export type HcItemStatus = (typeof HC_ITEM_STATUSES)[number];

/**
 * Every reason a batch result can carry on `skipped` or `rejected`. The phone
 * counts per type what the server did not store and shows the reason, so the
 * list is the contract it maps from; `hc-skip-reasons.test.ts` holds it
 * against every reason the write path emits, in both directions.
 */
export const HC_SKIP_REASONS = [
  // A reading HealthLog already has, from this or another source.
  "same_reading_other_source",
  "same_instant_exists",
  "profile_height_set",
  "hour_already_raw",
  "folded_window",
  "stale",
  "lower_than_stored",
  "would_lose_nutrients",
  "day_logged_elsewhere",
  "heavier_flow_same_day",
  // Removed in HealthLog; a sync does not bring it back.
  "deleted_in_healthlog",
  "excluded",
  "deleted",
  // Switched off, or arriving through a direct integration.
  "type_not_wanted",
  "cycle_module_off",
  "nutrients_module_off",
  "skipped_package",
  // Not usable as sent.
  "out_of_range",
  "malformed",
  "no_value",
  "unknown_stage",
  "out_of_bed",
  "unmapped_stage",
  "meal_record",
  "unit_mismatch",
  "unknown_nutrient",
  "value_out_of_range",
  "time_invalid",
  "empty",
  "unwritable",
  // The write failed on the server.
  "write_failed",
  "upsert_failed",
] as const;

export const hcBatchResultSchema = z
  .object({
    accepted: z
      .number()
      .int()
      .nonnegative()
      .meta({ description: "Items not answered `rejected`." }),
    results: z.array(
      z
        .object({
          kind: z.enum(["record", "aggregate", "delete"]),
          index: z.number().int().nonnegative(),
          status: z.enum(HC_ITEM_STATUSES),
          reason: z
            .string()
            .optional()
            .meta({
              description:
                "Why an item was skipped or rejected: " +
                HC_SKIP_REASONS.map((r) => `\`${r}\``).join(", ") +
                ".",
            }),
          state: z.string().optional().meta({
            description:
              "On a stored `NutritionRecord` that carried `replaces`: names what the meal holds now, for `replaces` of its next send. Opaque.",
          }),
          refusedRows: z
            .object({ count: z.number().int().positive(), reason: z.string() })
            .strict()
            .optional()
            .meta({
              description:
                "Only on an item that becomes several rows (a heart-rate series, a sleep session, a blood pressure, a period, a screen-time day) and only when some were refused: how many, and why the first was (`out_of_range`, `malformed` or `unwritable`). `status` speaks for the item as a whole and can read `inserted` beside it. Refused rows are final; sending the item again does not store them.",
            }),
        })
        .strict(),
    ),
  })
  .meta({
    id: "HealthConnectBatchResult",
    description:
      "One result per item, index-aligned per kind. Neither `rejected` nor a skip holds a change token back; only a non-2xx answer does.",
  });

export const hcPairRequestSchema = z
  .object({
    // The web shows the code in groups, so it may be typed with their spaces.
    code: z
      .string()
      .overwrite((typed) => typed.replace(/\s+/g, "").toLowerCase())
      .regex(HC_PAIRING_CODE_PATTERN)
      .meta({
        description:
          "The one-time code, `hcp_` and 32 hex. Spaces and capitals are ignored, so a typed code works as shown.",
      }),
    installId: z
      .string()
      .regex(/^[A-Za-z0-9_-]{16,128}$/)
      .meta({
        description:
          "A random id the app generates once per install. It names the device in every later `X-Device-Id` header.",
      }),
    deviceModel: z.string().trim().min(1).max(128).optional(),
    appVersion: z.string().trim().min(1).max(32).optional(),
  })
  .strict()
  .meta({ id: "HealthConnectPairRequest" });

export const hcPairResultSchema = z
  .object({
    token: z.string().meta({
      description:
        "An `hlk_` Bearer token with the single scope `health-connect:write`. Shown once.",
    }),
    tokenExpiresAt: isoDateTime(),
    deviceId: z.string(),
    server: z.object({ version: z.string() }),
  })
  .meta({ id: "HealthConnectPairResult" });

export const hcPairingResultSchema = z
  .object({
    code: z.string().regex(HC_PAIRING_CODE_PATTERN),
    expiresAt: isoDateTime(),
    link: z.string().meta({
      description:
        "`healthlog-sync://pair?server=<origin>&code=<code>`, the payload of the QR code.",
    }),
  })
  .meta({ id: "HealthConnectPairingResult" });

export const hcStateResultSchema = z
  .object({
    serverNow: isoDateTime(),
    tokenExpiresAt: isoDateTime().nullable(),
    wantedTypes: z.array(z.string()).meta({
      description:
        "Record types the server takes now. A record of any other type is answered `skipped`, reason `type_not_wanted`. `NutritionRecord` is listed only while the account's nutrients module is on and the cycle types (menstruation and the cycle details) only while its cycle module is on, so the list grows when a module is turned on; the app reads a newly listed type's history from its start.",
    }),
    wantedAggregates: z.array(z.string()).meta({
      description:
        "Day-total metrics the server takes now. `HYDRATION_VOLUME_TOTAL` is listed only while the account's nutrients module is on. `SCREEN_TIME_DAY` is listed by a server that takes phone usage. `OXYGEN_SATURATION_PCT` and `RESPIRATORY_RATE_PER_MIN` (hourly SpO2 and respiratory rate before `rawDenseFrom`) are listed whenever `OxygenSaturationRecord` and `RespiratoryRateRecord` are wanted types.",
    }),
    skipPackages: z.array(z.string()).meta({
      description:
        "Apps whose data reaches HealthLog through a direct integration. Their records are answered `skipped`, reason `skipped_package`; the app need not send them.",
    }),
    rawHeartRateDays: z.number().int().positive(),
    rawHeartRateFrom: isoDateTime().meta({
      description:
        "Heart rate before this instant is sent as `HEART_RATE_BPM` hourly aggregates, from it on as samples.",
    }),
    rawDenseFrom: isoDateTime().meta({
      description:
        "SpO2 and respiratory rate before this instant are sent as `OXYGEN_SATURATION_PCT` and `RESPIRATORY_RATE_PER_MIN` hourly aggregates, from it on as raw records: the boundary the nightly fold folds older readings at. Read only by an app that sends those aggregates.",
    }),
    historyFrom: isoDateTime().nullable().meta({
      description: "How far back to read; null is the whole history.",
    }),
    storesRoutes: z.boolean().meta({
      description:
        "v1.51: whether this account keeps GPS routes (`storeWorkoutRoutes`). While it is false the batch drops a session's `route`, so an app sends one only when this is true; on a server that does not send the field, an app sends none.",
    }),
    capabilities: z.array(z.string()).meta({
      description:
        "What this server understands beyond the first contract, so an app can send a newer field without an older server refusing the batch. `record-origin`: a record may carry `device`. `record-detail`: a record may carry `recordingMethod`, and a sleep, exercise or mindfulness session `title` and `notes`. `workout-detail`: an exercise session may carry `totals`, `samples` and `route`. `gzip`: a batch may be sent with `Content-Encoding: gzip`; the decompressed body is held to `maxBytes`. `day-total-replaces`: a day total may carry `replaces`. `meal-replaces`: a `NutritionRecord` may carry `replaces`, and its result then carries the meal's `state`.",
    }),
    types: z
      .record(
        z.string(),
        z.object({ newestAt: isoDateTime().nullable() }).strict(),
      )
      .meta({
        description:
          "Per record type, the newest reading the server holds from Health Connect, null when it holds none.",
      }),
    rereads: z
      .record(
        z.string(),
        z
          .object({
            key: z.string().meta({
              description:
                "Changes with every request. The app remembers the last key it acted on, per entry.",
            }),
            from: isoDateTime().nullable().meta({
              description:
                "Read records from this instant on; null is the whole history.",
            }),
          })
          .strict(),
      )
      .optional()
      .meta({
        description:
          "v1.51: what the server asks the phone to read again from Health Connect, by record type or aggregate metric; usually empty. An entry whose `key` the app has not acted on yet is read once from `from` and sent as `backfill`, and the type's change token stays where it is. The server names a kind after it turned its readings away or lost them (a sync exclusion was removed, a backup was restored) and only what it takes now; an app may ignore it.",
      }),
    limits: z
      .object({
        maxItems: z.number().int(),
        maxSamples: z.number().int(),
        maxBytes: z.number().int(),
        batchesPerMinute: z.number().int(),
        backfillWindowDays: z.number().int(),
        maxInFlight: z.number().int(),
      })
      .strict(),
  })
  .meta({ id: "HealthConnectState" });
