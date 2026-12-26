/**
 * OpenAPI route table for meal entries (`/api/nutrition/meals`, #1116).
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`. Bodies come
 * from `@/lib/validations/nutrition-meals` so the wire contract stays
 * single-source. Feature key for clients: `nutrition.meals`.
 */
import type { ZodOpenApiObject } from "zod-openapi";
import { z } from "zod/v4";

import {
  MAX_MEAL_ITEMS_PER_BATCH,
  mealAfterQuerySchema,
  mealAfterResponseSchema,
  mealBatchResponseSchema,
  mealBatchSchema,
  mealListQuerySchema,
  mealListResponseSchema,
} from "@/lib/validations/nutrition-meals";
import {
  dataEnvelope,
  errorEnvelope,
  idempotencyKeyParameter,
  idempotentWrite,
  recordRefusal,
  stdResponses,
} from "./shared";

const MODULE_OFF =
  "The opt-in `nutrients` module is off for this account (errorCode `module.disabled`). Stop syncing meals and do not retry.";

const moduleDisabled = {
  "403": {
    description: MODULE_OFF,
    content: { "application/json": { schema: errorEnvelope } },
  },
} as const;

const pathId = { path: z.object({ id: z.string() }) };

const notFound = {
  "404": {
    description:
      "`nutrition.meals.notFound`: no live meal with this id on the record.",
    content: { "application/json": { schema: errorEnvelope } },
  },
};

const ok = (description: string, schema: z.ZodType, id: string) => ({
  description,
  content: { "application/json": { schema: dataEnvelope(schema, id) } },
});

export const nutritionMealPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/nutrition/meals/batch": {
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Nutrients"],
      summary: "Ingest meal entries (v1.50)",
      description:
        `Meals as a food tracker logged them: time, name, meal type and the nutrients of that one meal, a detail layer under the day totals of \`POST /api/nutrients/batch\`. Keep posting the day totals: sums, charts and targets read only them, and a meal is never added into a total.\n\n` +
        `A cookie session or the native login's token writes source APPLE_HEALTH; a \`measurements:write\` token (a bridge) writes EXTERNAL; the body never names the source. \`externalId\` is an opaque string of the client (iOS: the food correlation's UUID, or \`hkg:<sha256 hex>\` for a group of loose dietary samples, grouped on the device by source, start, end and food type), unique per account and source. A re-post of the same id with any field different answers \`updated\` and replaces the meal whole (a nutrient left out is removed); the same content answers \`unchanged\`. An entry with \`replaces\` takes nutrients out of a stored meal only when it names the meal's \`state\` (server feature \`nutrition.meal-replaces\`). A meal deleted through \`deletes\` comes back when the same source sends it again and answers \`updated\` under its old id (server feature \`nutrition.meal-source-deletions\`; before it, any deletion was final). A meal deleted in HealthLog stays deleted: the id answers \`skipped deleted\` from then on.\n\n` +
        `Nutrients are keyed by syncable catalog code, each \`{ amount, unit }\` in the catalog's canonical unit (the same pinned units as the day-total batch; never kJ or IU). At most ${MAX_MEAL_ITEMS_PER_BATCH} items over meals and deletes (422 \`nutrition.meals.batch.too_large\`), 2 MB body (413); a malformed field, a name over 200 characters after trimming included, refuses the whole batch 422 \`nutrition.meals.batch.invalid\`. Halving the batch on 413 or 422 is safe: nothing of a refused batch is stored. Rate limit 60/min. Behind the opt-in \`nutrients\` module.`,
      requestBody: {
        required: true,
        content: { "application/json": { schema: mealBatchSchema } },
      },
      responses: {
        ...idempotentWrite(),
        "200": ok(
          "Batch processed; one result per meal and per delete.",
          mealBatchResponseSchema,
          "MealBatchEnvelope",
        ),
        ...moduleDisabled,
        ...stdResponses,
      },
    },
  },
  "/api/nutrition/meals": {
    get: {
      tags: ["Nutrients"],
      summary: "List meal entries (v1.50)",
      description:
        "The live meals of a window, oldest first (at most 2000), and of each local day only the meals its energy total counts: the source whose day total wins, and within it one app (the one a Health Connect day total sums), so two apps mirroring the same meal list it once and the rows add up to the day total. Default window: the last 7 days; `from` and `to` at most 93 days apart. Cookie or wildcard token; READ on the measurements section of a shared record. Behind the opt-in `nutrients` module.",
      requestParams: { query: mealListQuerySchema },
      responses: {
        "200": ok("The meals.", mealListResponseSchema, "MealListEnvelope"),
        ...recordRefusal(MODULE_OFF),
        ...stdResponses,
      },
    },
  },
  "/api/nutrition/meals/{id}": {
    delete: {
      tags: ["Nutrients"],
      summary: "Delete a meal entry (v1.50)",
      description:
        "Marks the meal deleted. A tombstone rather than a removal, so the source's next sync does not bring it back. The owner's cookie session or wildcard token only; narrow tokens are refused 403. Audits as `nutrition.meals.delete`.",
      requestParams: pathId,
      responses: {
        "200": ok(
          "Meal deleted.",
          z.object({ id: z.string(), deleted: z.literal(true) }),
          "DeleteMealEnvelope",
        ),
        ...moduleDisabled,
        ...notFound,
        ...stdResponses,
      },
    },
  },
  "/api/nutrition/meals/{id}/after": {
    get: {
      tags: ["Nutrients"],
      summary: "After-meal view (v1.50)",
      description:
        "Heart rate, glucose (while the glucose module is on) and logged symptoms (while the illness module is on) in the window after the meal's start, against the 30 minutes before it. Read-only, computed on the server, no model involved. Describes what was measured after a meal, never a cause.",
      requestParams: { ...pathId, query: mealAfterQuerySchema },
      responses: {
        "200": ok(
          "The after-meal view.",
          mealAfterResponseSchema,
          "MealAfterEnvelope",
        ),
        ...recordRefusal(MODULE_OFF),
        ...notFound,
        ...stdResponses,
      },
    },
  },
};
