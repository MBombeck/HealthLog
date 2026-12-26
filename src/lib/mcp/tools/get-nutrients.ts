import { z } from "zod/v4";

import { annotate } from "@/lib/logging/context";
import { getNutrients } from "@/lib/mcp/nutrients-read";
import { READ_ONLY_ANNOTATIONS, type McpToolDefinition } from "./types";

/**
 * Output schema for `get_nutrients` — either the presence overview (no
 * `nutrient` arg) or one nutrient's per-day series + reference. Every field
 * beyond `present` is optional so both shapes validate against one schema.
 */
const summaryOutput = z.object({
  mean: z.number().nullable(),
  loggedDays: z.number(),
  coverageDays: z.number(),
  percent: z.number().nullable(),
  percentOf: z.enum(["personal", "reference"]).nullable(),
  daysAboveLimit: z.number().nullable(),
  daysAboveUpperLimit: z.number().nullable(),
  daysWithIntake: z.number(),
});
const effectiveTargetOutput = z
  .object({
    value: z.number(),
    origin: z.enum(["personal", "reference"]),
    direction: z.enum(["target", "limit"]),
  })
  .nullable();

/** Amounts per source; only the sources that reported one are keys. */
const bySourceOutput = z.record(z.string(), z.number());
const upperLimitOutput = z
  .object({
    value: z.number(),
    unit: z.string(),
    scope: z.enum(["total", "supplemental"]),
    form: z
      .enum(["retinol", "folic_acid", "magnesium_salts", "alpha_tocopherol"])
      .nullable(),
    source: z.string(),
  })
  .nullable();

const getNutrientsOutput: z.ZodRawShape = {
  present: z.boolean(),
  reason: z.string().optional(),
  windowDays: z.number().optional(),
  // Overview mode.
  nutrients: z
    .array(
      z.object({
        nutrient: z.string(),
        label: z.string(),
        unit: z.string(),
        latestDay: z.string(),
        latestAmount: z.number(),
        daysWithData: z.number(),
        latestBySource: bySourceOutput,
        upperLimit: upperLimitOutput,
        latestAboveUpperLimit: z.boolean().nullable(),
        summary: summaryOutput.optional(),
        effectiveTarget: effectiveTargetOutput.optional(),
      }),
    )
    .optional(),
  energyShares: z
    .object({
      days: z.number(),
      carbohydrates: z.number(),
      fat: z.number(),
      protein: z.number(),
      alcohol: z.number().nullable(),
      proteinPerKg: z.number().nullable(),
    })
    .nullable()
    .optional(),
  // Per-nutrient mode.
  nutrient: z.string().optional(),
  label: z.string().optional(),
  unit: z.string().optional(),
  days: z
    .array(
      z.object({
        day: z.string(),
        amount: z.number(),
        bySource: bySourceOutput,
        /** The app a day's Health Connect total was summed from. */
        sourceApp: z.string().nullable(),
        aboveUpperLimit: z.boolean().nullable(),
        logged: z.boolean(),
        partial: z.boolean(),
      }),
    )
    .optional(),
  upperLimit: upperLimitOutput.optional(),
  summary: summaryOutput.optional(),
  effectiveTarget: effectiveTargetOutput.optional(),
  reference: z
    .object({
      authority: z.enum(["EFSA", "IOM", "NIH ODS"]).optional(),
      kind: z.enum(["PRI", "AI", "safeLevel"]),
      direction: z.enum(["target", "upperGuidance"]),
      value: z.number(),
      source: z.string(),
    })
    .nullable()
    .optional(),
  personalTarget: z
    .object({
      value: z.number(),
      direction: z.enum(["target", "limit"]),
    })
    .nullable()
    .optional(),
};

export const getNutrientsTool: McpToolDefinition = {
  name: "get_nutrients",
  title: "Get nutrient intake",
  description:
    "Fetch the user's nutrient intake — water, caffeine, the tracked vitamins and minerals (sodium and potassium included), dietary energy in kcal, the macronutrients (protein, carbohydrates, fat and its saturated, monounsaturated and polyunsaturated parts, sugar, fiber) in g, cholesterol in mg, and alcohol in g of ethanol — as day totals across sources. Apple Health, Health Connect and a food-tracker bridge each report the whole day, so only the largest of them counts; a manual water entry and taken supplements add on top. Omit `nutrient` for a presence overview across every logged code (latest logged day, latest day's total, days with data). Pass a catalog code, or the nutrient's display name in any language HealthLog ships (e.g. 'water', 'magnesium', 'vitamin_d', 'Magnésium', 'Żelazo'), for that nutrient's per-day series over a trailing window (`windowDays`), plus its dietary reference (with the authority that set it: EFSA, or IOM for protein and carbohydrates) resolved against the user's own profile sex — omitted, never guessed, when sex is not on file or the nutrient has none — and the target the user set for it, if any. The per-day series lists only days with logged data: a day missing from `days` was not logged, not zero intake, so leave it out of any average or total rather than counting it as 0. A day that is present with amount 0 was logged as zero. Both modes carry `summary` per nutrient, computed by HealthLog over the window's finished days (today excluded): `mean` per logged day, `loggedDays`, `coverageDays`, `percent` of `effectiveTarget` (the user's own target, else the reference; null under seven logged days or for a limit), `daysAboveLimit` and `daysAboveUpperLimit`. Quote these rather than averaging the series yourself. `bySource` splits a day's amount by where it came from, `sourceApp` names the app behind a Health Connect total, `upperLimit` is the tolerable upper intake level where one is set, and `partial` marks today, which is still running. The overview also carries `energyShares`: percent of energy from carbohydrates, fat, protein and alcohol, and protein per kg of the latest weight. Gated on the opt-in `nutrients` module. Returns { present: false, reason: \"module_disabled\" } when the module is off, or { present: false } when nothing matches.",
  inputShape: {
    nutrient: z
      .string()
      .min(1)
      .max(40)
      .optional()
      .describe(
        "A catalog code (e.g. 'water', 'caffeine', 'vitamin_d', 'magnesium') or its display name in any language HealthLog ships. Omit for a presence overview across all logged nutrients.",
      ),
    days: z
      .number()
      .int()
      .min(1)
      .max(3650)
      .optional()
      .describe(
        "Trailing window in days. Overview mode (no `nutrient`) defaults to 14, capped at 3650 (the whole record). Per-nutrient mode defaults to 30, capped at 90.",
      ),
  },
  annotations: READ_ONLY_ANNOTATIONS,
  outputShape: getNutrientsOutput,
  async run(ctx, args) {
    const result = await getNutrients(ctx.userId, {
      nutrient: typeof args.nutrient === "string" ? args.nutrient : undefined,
      days: typeof args.days === "number" ? args.days : undefined,
    });
    annotate({
      action: { name: "mcp.tool.invoked" },
      meta: { tool: "get_nutrients", present: result.present },
    });
    return result;
  },
};
