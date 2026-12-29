/**
 * Zod schemas — meal entries (#1116).
 *
 * Shared between the routes under `src/app/api/nutrition/meals/**` and the
 * OpenAPI route table (`src/lib/openapi/routes/nutrition-meals.ts`), so the
 * wire contract stays single-source. Nutrient codes and units come from the
 * catalog (`@/lib/nutrients/catalog`); the per-entry checks against it run in
 * `@/lib/nutrition/meals/write`, so one bad code skips its meal instead of
 * refusing the batch around it.
 */
import { z } from "zod/v4";

import { NUTRIENT_CODES } from "@/lib/nutrients/catalog";
import {
  MAX_NAMED_STATES,
  MEAL_AFTER_HOURS,
  MEAL_NAME_MAX,
  MEAL_TYPES,
  WOULD_LOSE_NUTRIENTS,
} from "@/lib/nutrition/meals/shared";
import { isoDateTime } from "@/lib/validations/datetime";
import { plainText } from "@/lib/validations/plain-text";

/** Items per batch, over `meals` and `deletes` together. */
export const MAX_MEAL_ITEMS_PER_BATCH = 500;
/** Body ceiling of a batch. */
export const MEAL_BATCH_MAX_BYTES = 2 * 1024 * 1024;
/** Widest window `GET /api/nutrition/meals` answers, in days. */
export const MEAL_LIST_MAX_DAYS = 93;

const externalId = plainText().trim().min(1).max(200);

const namedState = z.string().min(1).max(64);

/** `replaces` on a meal, the same on both routes that take meals. */
export const mealReplacesSchema = z
  .union([namedState, z.array(namedState).min(1).max(MAX_NAMED_STATES)])
  .nullable()
  .meta({
    id: "MealReplaces",
    description: `The \`state\` the server last answered this device for the meal, null when the device holds none, or, after an answer got lost, a list of the few it may be, at most ${MAX_NAMED_STATES}. An entry that would take a nutrient or part of one out of the stored meal is taken only when one of these is the stored state; otherwise it is answered \`skipped\`, reason \`${WOULD_LOSE_NUTRIENTS}\`, and nothing of the entry is stored, a new name or time included: the server knows more of the meal than this device does. That answer carries no \`state\`. An entry whose amounts are all equal or higher is taken whatever this says. Without the field the entry replaces the meal whole, as before, and the reason never comes.`,
  });

export const mealTypeEnum = z.enum(MEAL_TYPES).meta({
  id: "MealType",
  description:
    "breakfast | lunch | dinner | snack | unknown. The server never guesses it from the clock.",
});

export const mealNutrientAmountSchema = z
  .object({
    amount: z.number().finite().min(0),
    unit: z.string().min(1).max(10),
  })
  .strict()
  .meta({
    id: "MealNutrientAmount",
    description:
      "An amount in the catalog's canonical unit for its code (kcal, g, mg, ug, ml). Any other unit skips the meal `unit_mismatch`; nothing is converted.",
  });

export const mealEntryInputSchema = z
  .object({
    externalId: externalId.meta({
      description:
        "The source's own id, 1 to 200 characters, opaque to the server and unique per account and source. iOS sends the UUID of an HKCorrelationTypeIdentifierFood sample, or `hkg:<sha256 hex>` for a group of loose dietary samples without a correlation (grouped on the device by source, start, end and food type). A re-post of the same id replaces the meal whole and answers `updated` (a group that lost members included), also after the source had it deleted; a deletion in HealthLog is final.",
    }),
    occurredAt: isoDateTime().meta({
      description: "When the meal was eaten (HealthKit `startDate`).",
    }),
    endedAt: isoDateTime().nullable().optional().meta({
      description:
        "The end of the meal when later than the start; null otherwise.",
    }),
    name: z
      .string()
      .trim()
      .max(MEAL_NAME_MAX)
      .nullable()
      .optional()
      .meta({
        description: `The food or meal name (HealthKit \`HKMetadataKeyFoodType\`), trimmed, then at most ${MEAL_NAME_MAX} characters; a longer one refuses the batch 422 like any other malformed field. Optional: absent, null or empty stores no name. Stored encrypted.`,
      }),
    mealType: mealTypeEnum.optional(),
    nutrients: z
      .record(z.string().min(1).max(40), mealNutrientAmountSchema)
      .refine((v) => Object.keys(v).length <= NUTRIENT_CODES.length, {
        message: `At most ${NUTRIENT_CODES.length} nutrients`,
      })
      .default({})
      .meta({
        description:
          "Keyed by syncable catalog code (`GET /api/nutrients/catalog`). The sum of the meal's member samples per code.",
      }),
    // Server feature `nutrition.meal-replaces`.
    replaces: mealReplacesSchema.optional(),
  })
  .strict()
  .meta({ id: "MealEntryInput" });

export type MealEntryInput = z.infer<typeof mealEntryInputSchema>;

export const mealBatchSchema = z
  .object({
    meals: z.array(mealEntryInputSchema).default([]),
    deletes: z.array(externalId).default([]).meta({
      description:
        "External ids the source deleted (HealthKit `HKDeletedObject.uuid`). Each becomes a tombstone the same source may lift by sending the meal again.",
    }),
  })
  .strict()
  .meta({
    id: "MealBatchRequest",
    description: `At most ${MAX_MEAL_ITEMS_PER_BATCH} items over meals and deletes together. The credential decides the source: a cookie session or a native-login token writes APPLE_HEALTH, a \`measurements:write\` token EXTERNAL. Meals are a detail layer; keep posting day totals to \`POST /api/nutrients/batch\`.`,
  });

export const MEAL_ENTRY_STATUSES = [
  "inserted",
  "updated",
  "unchanged",
  "skipped",
] as const;

export const MEAL_SKIP_REASONS = [
  "unit_mismatch",
  "unknown_nutrient",
  "value_out_of_range",
  "time_invalid",
  "empty",
  "deleted",
  WOULD_LOSE_NUTRIENTS,
  "unwritable",
  "upsert_failed",
] as const;

export type MealSkipReason = (typeof MEAL_SKIP_REASONS)[number];

export const mealBatchResponseSchema = z
  .object({
    processed: z.number().int().nonnegative(),
    inserted: z.number().int().nonnegative(),
    updated: z.number().int().nonnegative(),
    unchanged: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    meals: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        status: z.enum(MEAL_ENTRY_STATUSES),
        id: z.string().optional(),
        reason: z.enum(MEAL_SKIP_REASONS).optional(),
        state: z.string().optional().meta({
          description:
            "Names what the meal holds after this batch, for `replaces` of the next entry. Opaque: keep it as given, never build or compare it. On every result but `skipped`.",
        }),
      }),
    ),
    deletes: z.array(
      z.object({
        index: z.number().int().nonnegative(),
        status: z.enum(["deleted", "not_found"]),
      }),
    ),
  })
  .meta({
    id: "MealBatchResponse",
    description:
      "One result per meal and per delete, index-aligned with the request. `skipped` never fails the request. Reasons: unit_mismatch, unknown_nutrient, value_out_of_range, time_invalid, empty (no nutrient and no name), deleted (deleted in HealthLog; do not retry), would_lose_nutrients (the entry carries `replaces` and would take nutrients out of a stored meal whose state it does not name; do not retry and do not remember it as sent), unwritable (the database cannot hold what the meal carries; do not retry, its neighbours are stored), upsert_failed (transient; send again, the answer is not cached under the Idempotency-Key).",
  });

export const mealEntrySchema = z
  .object({
    id: z.string(),
    occurredAt: z.string(),
    endedAt: z.string().nullable(),
    name: z.string().nullable(),
    mealType: mealTypeEnum,
    source: z.enum([
      "APPLE_HEALTH",
      "HEALTH_CONNECT",
      "EXTERNAL",
      "SPARKYFITNESS",
    ]),
    nutrients: z.record(z.string(), mealNutrientAmountSchema),
  })
  .meta({
    id: "MealEntry",
    description:
      "One meal as its tracker logged it. `name` is null when none was sent or it cannot be opened.",
  });

export const mealListQuerySchema = z
  .object({
    from: isoDateTime().optional().meta({
      description: "Window start (inclusive). Default: `to` minus 7 days.",
    }),
    to: isoDateTime().optional().meta({
      description: "Window end (exclusive). Default: now.",
    }),
  })
  .refine(
    (q) =>
      !q.from ||
      !q.to ||
      (new Date(q.from) < new Date(q.to) &&
        new Date(q.to).getTime() - new Date(q.from).getTime() <=
          MEAL_LIST_MAX_DAYS * 86_400_000),
    {
      message: `from must be before to and at most ${MEAL_LIST_MAX_DAYS} days apart`,
    },
  );

export const mealListResponseSchema = z
  .object({ meals: z.array(mealEntrySchema) })
  .meta({ id: "MealList" });

export const mealAfterQuerySchema = z.object({
  hours: z.coerce
    .number()
    .int()
    .refine((h) => (MEAL_AFTER_HOURS as readonly number[]).includes(h), {
      message: `hours is one of ${MEAL_AFTER_HOURS.join(", ")}`,
    })
    .default(3)
    .meta({ description: "The window after the meal: 1, 2, 3 or 6 hours." }),
});

const windowStatSchema = z.object({
  mean: z.number().nullable(),
  max: z.number().nullable(),
  count: z.number().int().nonnegative(),
});

const seriesSchema = z
  .object({
    unit: z.string(),
    before: windowStatSchema,
    after: windowStatSchema,
    points: z.array(z.object({ t: z.string(), v: z.number() })),
  })
  .nullable();

export const mealAfterResponseSchema = z
  .object({
    mealId: z.string(),
    meal: mealEntrySchema,
    hours: z.number().int(),
    window: z.object({
      before: z.object({ from: z.string(), to: z.string() }),
      after: z.object({ from: z.string(), to: z.string() }),
    }),
    heartRate: seriesSchema,
    glucose: seriesSchema,
    symptoms: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        at: z.string(),
        severity: z.number().int().nullable(),
      }),
    ),
  })
  .meta({
    id: "MealAfterView",
    description:
      "Readings after a meal against the 30 minutes before it. Read-only, computed on the server, no model involved. Observations next to a meal, never a cause: word it 'after the meal', never 'because of'. heartRate and glucose are null when the window holds no reading of that kind; glucose is in the reader's glucose unit.",
  });
