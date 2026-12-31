/**
 * Zod schemas — nutrient intake sync (v1.28).
 *
 * Shared between the runtime request parsing
 * (`src/app/api/nutrients/**`) and the OpenAPI route table
 * (`src/lib/openapi/routes/nutrients.ts`) so the wire contract stays
 * single-source. The closed `nutrient` code set comes from the
 * code-side catalog (`src/lib/nutrients/catalog.ts`).
 */
import { z } from "zod/v4";

import {
  NUTRIENT_CATALOG,
  NUTRIENT_CODES,
  SYNCABLE_NUTRIENT_CODES,
} from "@/lib/nutrients/catalog";
import { isoDateTime } from "@/lib/validations/datetime";
import { dayTotalReplacesSchema } from "@/lib/validations/day-total-replaces";

export const MAX_NUTRIENT_ENTRIES_PER_BATCH = 500;

export const nutrientCodeEnum = z.enum(NUTRIENT_CODES).meta({
  id: "NutrientCode",
  description:
    "Closed nutrient catalog code: the vitamins and minerals (sodium and potassium included), water, caffeine, dietary energy (`energy`, kcal), the macronutrients (`protein`, `carbohydrates`, `fat`, `saturated_fat`, `monounsaturated_fat`, `polyunsaturated_fat`, `sugar`, `fiber`, g), `cholesterol` (mg), `alcohol` (grams of ethanol), and (responses only) `dha` and `epa`, which only a supplement's composition produces. The set grows; decode unknown values leniently.",
});

/**
 * The codes the batch accepts: the catalogue without the supplement-only
 * codes.
 */
export const syncableNutrientCodeEnum = z.enum(SYNCABLE_NUTRIENT_CODES).meta({
  id: "SyncableNutrientCode",
  description:
    "A nutrient code the batch accepts: the HealthKit Dietary vitamin, mineral, energy and macronutrient types, water and caffeine, plus `alcohol` (grams of ethanol; HealthKit counts drinks, so the caller converts), `choline` and `silicon` (no HealthKit type). Never `dha` or `epa`.",
});

/**
 * One day-total entry. `day` is YYYY-MM-DD in the user's IANA timezone,
 * computed client-side (the `stats:` day-key contract); the server
 * trusts the string after regex + calendar sanity, no re-derivation.
 * `unit` deliberately rides the wire even though the catalog pins it:
 * a µg/mg confusion is a silent 1000× corruption (kJ read as kcal a 4.184×
 * one) and the one-string echo is the cheapest guard — a mismatch skips the
 * entry.
 */
export const nutrientEntrySchema = z
  .object({
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    nutrient: syncableNutrientCodeEnum,
    unit: z.string().min(1).max(10),
    amount: z.number().finite().min(0),
    externalSourceVersion: z.string().min(1).max(120).optional(),
    computedAt: isoDateTime().optional().meta({
      description:
        "When the client computed the total. An entry computed earlier than the stored total is answered `skipped`, reason `stale`, and the later total stays; without it the last write wins. A time more than five minutes ahead of the server's clock counts as the moment it arrives. Server feature `nutrients.computed-at`; an older server ignores the field.",
    }),
    // Server feature `nutrients.replaces`; an older server ignores the field.
    replaces: dayTotalReplacesSchema.optional(),
  })
  .meta({
    id: "NutrientIntakeEntry",
    description:
      "One nutrient day total. day = YYYY-MM-DD in the user's IANA timezone; unit must equal the catalog's canonical unit for the code (mg | ug | ml | g | kcal) or the entry is skipped unit_mismatch. Energy is kcal only; a kJ value is skipped, never converted.",
  });

export const nutrientBatchSchema = z
  .object({
    entries: z
      .array(nutrientEntrySchema)
      .min(1)
      .max(MAX_NUTRIENT_ENTRIES_PER_BATCH),
  })
  .meta({
    id: "NutrientBatchRequest",
    description:
      "Bulk day-total upsert, max 500 entries. Upsert key is the composite primary key (userId, day, nutrient, source). The credential decides the source, never the body: a cookie session or a native-login token writes the APPLE_HEALTH row, a `measurements:write` token the EXTERNAL row. A manual water entry is never clobbered. A re-post replaces the stored total, unless both carry `computedAt` and the stored one is later, or the entry carries `replaces`, is lower and does not name it; post 0 to correct a day.",
  });

/** Per-entry outcome — a re-post is by definition an update, never a duplicate. */
export const nutrientEntryResultSchema = z
  .object({
    index: z.number().int().min(0),
    status: z.enum(["inserted", "updated", "skipped"]),
    reason: z.string().optional(),
  })
  .meta({
    id: "NutrientEntryResult",
    description:
      "Per-entry ingest outcome. skipped reasons: unit_mismatch | value_out_of_range | day_invalid | stale | lower_than_stored | unwritable. `stale`: the stored total was computed later than this one (`computedAt`) and stays. `lower_than_stored`: the stored total is higher and the entry's `replaces` does not name it. `unwritable`: the database refused the row. All are verdicts on the entry itself and terminal: resending it unchanged is skipped again, so log and drop it. Servers before v1.51 also sent `upsert_failed`, a write failure on the server's side to send again; since v1.51 such a failure answers the whole request with a 500.",
  });

export const nutrientBatchResponseSchema = z
  .object({
    processed: z.number().int().min(0),
    inserted: z.number().int().min(0),
    updated: z.number().int().min(0),
    skipped: z.array(
      z.object({ index: z.number().int().min(0), reason: z.string() }),
    ),
    entries: z.array(nutrientEntryResultSchema),
  })
  .meta({
    id: "NutrientBatchResponse",
    description:
      "An entry that cannot be stored surfaces as skipped. A write that fails for a reason that may pass fails the request with a 500: send it again.",
  });

/**
 * The longest window a nutrient read takes: the "All" range (about ten
 * years, the chart standard's `ALL_RANGE_DAYS`).
 */
export const NUTRIENT_MAX_WINDOW_DAYS = 3650;

/** `GET /api/nutrients` query — window size in days, default 14. */
export const nutrientOverviewQuerySchema = z.object({
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(NUTRIENT_MAX_WINDOW_DAYS)
    .default(14),
});

/** What the finished days of a window add up to. */
export const nutrientPeriodSummarySchema = z
  .object({
    mean: z
      .number()
      .nullable()
      .describe(
        "Mean per logged day; null without one. Missing days never count as zero.",
      ),
    loggedDays: z.number().int().min(0),
    coverageDays: z
      .number()
      .int()
      .min(0)
      .describe(
        "The days the code could have been logged on: days with energy logged or the code itself; for water, caffeine and alcohol every day from the code's first logged day in the window.",
      ),
    percent: z
      .number()
      .int()
      .nullable()
      .describe(
        "Rounded share of the mean in `effectiveTarget` when that is an amount to reach; null below seven logged days, for a limit, or without a target.",
      ),
    percentOf: z.enum(["personal", "reference"]).nullable(),
    daysAboveLimit: z
      .number()
      .int()
      .nullable()
      .describe(
        "Logged days above `effectiveTarget` when that is a limit (sodium, caffeine, or a limit the person set); null otherwise.",
      ),
    daysAboveUpperLimit: z
      .number()
      .int()
      .nullable()
      .describe("Logged days above the upper intake level; null without one."),
    daysWithIntake: z
      .number()
      .int()
      .describe("Logged days with an amount above zero."),
  })
  .meta({
    id: "NutrientPeriodSummary",
    description:
      "The window's finished days (today is still running and stays out), summarised by the server so every client shows the same numbers. A day without a row is missing, never zero intake; a logged zero counts.",
  });

/** The line a series is measured against. */
export const effectiveNutrientTargetSchema = z
  .object({
    value: z.number(),
    origin: z.enum(["personal", "reference"]),
    direction: z.enum(["target", "limit"]),
  })
  .meta({
    id: "EffectiveNutrientTarget",
    description:
      "The person's own target if set, else the dietary reference (an upper-guidance reference reads as `limit`). Null when neither exists. Clients draw and compare against this and never rank the two themselves.",
  });

/** The energy shares of the macronutrients. */
export const nutrientEnergySharesSchema = z
  .object({
    days: z.number().int().min(1),
    carbohydrates: z.number().int(),
    fat: z.number().int(),
    protein: z.number().int(),
    alcohol: z.number().int().nullable(),
    proteinPerKg: z.number().nullable(),
  })
  .meta({
    id: "NutrientEnergyShares",
    description:
      "Percent of energy from carbohydrates, fat, protein and alcohol (4, 4, 9 and 7 kcal per gram) over the window's finished days that log all three macronutrients; `alcohol` is null when none was logged on those days. `proteinPerKg` is the mean protein per kilogram of the latest weight, null without one. EFSA ranges: carbohydrates 45 to 60 %, fat 20 to 35 %, protein 0.83 g/kg.",
  });

/**
 * v1.43 — the tolerable upper intake level of a nutrient (EFSA), applied by
 * the server to the day's total or to the supplemental share as `scope` says.
 */
export const nutrientUpperLimitSchema = z
  .object({
    value: z.number(),
    unit: z.string(),
    scope: z.enum(["total", "supplemental"]),
    form: z
      .enum(["retinol", "folic_acid", "magnesium_salts", "alpha_tocopherol"])
      .nullable()
      .describe(
        "v1.43 — the chemical form the level is set for, where narrower than the nutrient: `retinol` (vitamin A: preformed retinol only, beta-carotene does not count), `folic_acid`, `magnesium_salts` (readily dissociable salts in supplements), `alpha_tocopherol`. `null` where the level covers the nutrient as such. Phrase it in the reader's language; skip an unknown value.",
      ),
    source: z
      .string()
      .describe(
        "The bare citation (EFSA overview and the opinion it rests on), not prose. Every level here is the adult one.",
      ),
  })
  .meta({
    id: "NutrientUpperLimit",
    description:
      "The tolerable upper intake level, with the unit, whether it applies to the total intake or to the supplemental share only, and the cited source. `null` where no level is established.",
  });

/** A day total split by the sources that counted toward it. */
export const nutrientBySourceSchema = z
  .object({
    APPLE_HEALTH: z.number().optional(),
    HEALTH_CONNECT: z.number().optional(),
    EXTERNAL: z.number().optional(),
    SPARKYFITNESS: z.number().optional(),
    MANUAL: z.number().optional(),
    SUPPLEMENT: z.number().optional(),
  })
  .meta({
    id: "NutrientAmountBySource",
    description:
      "The amount split by the sources that counted: synced from Apple Health, imported from Health Connect, posted by a bridge token (EXTERNAL), pulled from SparkyFitness (SPARKYFITNESS), entered by hand, and counted from taken supplement doses. APPLE_HEALTH, HEALTH_CONNECT, EXTERNAL and SPARKYFITNESS each report the whole day, usually the same meals, so only the largest of them counts and the others are absent here; MANUAL and SUPPLEMENT add on top. The values sum to the day's total. A source that did not count is absent. Decode unknown keys leniently.",
  });

export const nutrientOverviewSchema = z
  .object({
    windowDays: z.number().int().min(1),
    nutrients: z.array(
      z.object({
        nutrient: nutrientCodeEnum,
        label: z
          .string()
          .nullable()
          .optional()
          .describe(
            "v1.51 — the nutrient's name in the response language, null for a code without one. Never the code: show your own name then.",
          ),
        unit: z.string(),
        latestDay: z.string(),
        latestAmount: z.number(),
        daysWithData: z.number().int().min(1),
        latestBySource: nutrientBySourceSchema
          .optional()
          .describe("v1.43 — `latestAmount` split by source."),
        upperLimit: nutrientUpperLimitSchema
          .nullable()
          .optional()
          .describe("v1.43 — the nutrient's upper intake level, or null."),
        latestAboveUpperLimit: z
          .boolean()
          .nullable()
          .optional()
          .describe(
            "v1.43 — whether the latest day is above the upper limit; null without one.",
          ),
        summary: nutrientPeriodSummarySchema
          .optional()
          .describe("v1.51 — the window's finished days, summarised."),
        effectiveTarget: effectiveNutrientTargetSchema
          .nullable()
          .optional()
          .describe("v1.51 — the line the summary is measured against."),
      }),
    ),
    energyShares: nutrientEnergySharesSchema
      .nullable()
      .optional()
      .describe(
        "v1.51 — the energy shares of the macronutrients over the window; null without a day logging all three.",
      ),
    firstDay: z
      .string()
      .nullable()
      .optional()
      .describe(
        "v1.51 — the first day the record holds any nutrient, or null.",
      ),
    lastAttempt: z
      .object({
        at: isoDateTime(),
        topReason: z.string(),
      })
      .nullable()
      .meta({
        description:
          "Non-null only when `nutrients` is empty AND the most recent nutrient-batch call landed nothing — the most common skip reason from that call, so the client can say a sync arrived and why instead of a bare empty state.",
      }),
  })
  .meta({
    id: "NutrientIntakeOverview",
    description:
      "Per-nutrient window summary in catalog order: latest synced day + total, and the count of days carrying data inside the window. Nutrients without data in the window are omitted.",
  });

/**
 * `POST /api/nutrients/water` body (v1.29) — manual water quick-add.
 *
 * Water only in slice 1 (manual vitamin entry is out of scope — see
 * the design memo). `amountMl` is bounded to the catalog's own
 * per-day plausibility cap for water; `mode: "add"` increments the
 * MANUAL row for `day`, `mode: "set"` overwrites it (the "edit
 * today's total" undo path). `day` defaults server-side to the
 * caller's current local day when omitted.
 */
export const nutrientWaterWriteSchema = z
  .object({
    amountMl: z
      .number()
      .finite()
      .min(0)
      .max(NUTRIENT_CATALOG.water.plausibleDailyMax),
    mode: z.enum(["add", "set"]),
    day: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  })
  // Setting 0 removes the day's hand-entered water; adding nothing is a slip.
  .refine((write) => write.mode === "set" || write.amountMl >= 1, {
    message: "An added amount is at least 1 ml.",
    path: ["amountMl"],
  })
  .meta({
    id: "NutrientWaterWriteRequest",
    description:
      "Manual water quick-add against the MANUAL source row. add increments today's manual total by at least 1 ml; set overwrites it, and since v1.51.0 (`nutrients.water-set-zero`) takes 0, which removes the hand-entered total: the day is then as unrecorded as before its first entry, unless another source has a total. Never touches the APPLE_HEALTH row.",
  });

export const nutrientWaterWriteResponseSchema = z
  .object({
    day: z.string(),
    nutrient: z.literal("water"),
    source: z.literal("MANUAL"),
    amount: z.number(),
    unit: z.string(),
  })
  .meta({
    id: "NutrientWaterWriteResponse",
    description: "The MANUAL water row after the add/set write.",
  });

/** A target or limit the user set for one nutrient. */
export const nutrientPersonalTargetSchema = z
  .object({
    value: z.number().positive(),
    direction: z.enum(["target", "limit"]),
  })
  .meta({
    id: "NutrientPersonalTarget",
    description:
      "A user-set daily amount in the nutrient's canonical unit. `target` = an amount to reach, `limit` = an amount to stay under.",
  });

/** `GET /api/nutrients/daily` query — one nutrient's day-bucketed series. */
export const nutrientDailyQuerySchema = z.object({
  nutrient: nutrientCodeEnum,
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(NUTRIENT_MAX_WINDOW_DAYS)
    .default(30),
});

/** `GET /api/nutrients/energy-balance?days=N`. */
export const energyBalanceQuerySchema = z.object({
  days: z.coerce.number().int().min(7).max(90).default(30),
});

const kcal = () => z.number().int().nullable();

/** The energy balance read; shaped by `computeEnergyBalance`. */
export const energyBalanceResponseSchema = z.object({
  windowDays: z.number().int(),
  days: z
    .array(
      z.object({
        day: z.string().meta({ format: "date" }),
        intakeKcal: kcal().describe(
          "The day's folded `energy` intake; null when nothing was logged (never 0).",
        ),
        restingKcal: kcal().describe(
          "Resting energy: the day's `BASAL_ENERGY_BURNED` sum, else the Mifflin-St Jeor estimate, else null.",
        ),
        restingEstimated: z
          .boolean()
          .describe("True when `restingKcal` is the estimate, not a reading."),
        activeKcal: kcal().describe(
          "The day's `ACTIVE_ENERGY_BURNED` sum, or null.",
        ),
        expenditureKcal: kcal().describe(
          "Resting plus active; null when either is missing.",
        ),
        balanceKcal: kcal().describe(
          "Intake minus expenditure; negative is a deficit. Null when either is missing.",
        ),
        trendKcal: kcal().describe(
          "Mean balance of the seven days ending here, once four of them hold one; null on the partial day.",
        ),
        partial: z
          .boolean()
          .describe(
            "Today, still running: outside the trend and the window means.",
          ),
      }),
    )
    .describe("One entry per local day, oldest first."),
  summary: z.object({
    daysWithBalance: z.number().int(),
    meanIntakeKcal: kcal(),
    meanExpenditureKcal: kcal(),
    meanBalanceKcal: kcal(),
  }),
  estimateGaps: z
    .array(z.enum(["weight", "height", "birthDate", "sex"]))
    .describe(
      "What the resting estimate lacks; empty when it can be made. A day without a resting reading has no expenditure while any is missing.",
    ),
});

const resolvedNutrientReferenceSchema = z.object({
  authority: z
    .enum(["EFSA", "IOM", "NIH ODS"])
    .optional()
    .describe(
      "The body that set the value: EFSA wherever it sets a per-day value, IOM for protein and carbohydrates, NIH ODS for chromium.",
    ),
  kind: z.enum(["PRI", "AI", "safeLevel"]),
  direction: z.enum(["target", "upperGuidance"]),
  value: z.number(),
  source: z.string(),
});

export const nutrientDailySeriesSchema = z
  .object({
    nutrient: nutrientCodeEnum,
    unit: z.string(),
    windowDays: z.number().int().min(1),
    days: z.array(
      z.object({
        day: z.string(),
        amount: z.number(),
        bySource: nutrientBySourceSchema
          .optional()
          .describe("v1.43 — the day's amount split by source."),
        sourceApp: z
          .string()
          .nullable()
          .optional()
          .describe(
            "v1.51: the app the day's `HEALTH_CONNECT` amount was summed from, by name (its package where the name is unknown). Null where another source counted, and for water from the sync, which Health Connect adds up over its apps itself.",
          ),
        aboveUpperLimit: z
          .boolean()
          .nullable()
          .optional()
          .describe(
            "v1.43 — whether the day is above the upper limit; null without one.",
          ),
        logged: z
          .boolean()
          .optional()
          .describe(
            "v1.51 — whether the day holds a recorded amount. False is a missing day (its `amount` 0 is a placeholder, not intake); a logged zero is true.",
          ),
        partial: z
          .boolean()
          .optional()
          .describe("v1.51 — today, still running: outside `summary`."),
      }),
    ),
    reference: resolvedNutrientReferenceSchema.nullable(),
    personalTarget: nutrientPersonalTargetSchema
      .nullable()
      .optional()
      .describe(
        "The target or limit the user set for this nutrient (`PATCH /api/nutrients/targets`), or null. A chart prefers it over `reference`.",
      ),
    upperLimit: nutrientUpperLimitSchema
      .nullable()
      .optional()
      .describe("v1.43 — the nutrient's upper intake level, or null."),
    effectiveTarget: effectiveNutrientTargetSchema
      .nullable()
      .optional()
      .describe("v1.51 — the line the series is measured against."),
    summary: nutrientPeriodSummarySchema
      .optional()
      .describe("v1.51 — the window's finished days, summarised."),
    firstDay: z
      .string()
      .nullable()
      .optional()
      .describe(
        "v1.51 — the first day the record holds any nutrient, or null.",
      ),
  })
  .meta({
    id: "NutrientDailySeries",
    description:
      "Dense day-bucketed series (one entry per day in the window, 0 and `logged: false` for a day with no data; a window above 90 days starts at `firstDay`). A day's amount is the largest of the day-total sources plus the additive ones (see NutrientAmountBySource). Carries the dietary reference resolved against the caller's profile sex (null when sex is unknown on the profile or the nutrient has none) and the user's own target, if set.",
  });
