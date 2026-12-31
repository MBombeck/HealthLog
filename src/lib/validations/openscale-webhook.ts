/**
 * What openScale-sync posts to a webhook, as its source writes it
 * (`WebhookSync.kt`, 0.6.3 to 0.6.5): one weigh-in with `event` beside its
 * fields, a set of them under `measurements`, a deletion by user and instant,
 * a `clear` for a user, and a `test`. Fields HealthLog does not read (`id`,
 * a value's `name`) are ignored.
 */
import { z } from "zod/v4";

import { isoDateTime } from "@/lib/validations/datetime";

/** A first sync carries the whole history in one post. */
export const OPENSCALE_WEBHOOK_MAX_BYTES = 16 * 1024 * 1024;
export const OPENSCALE_WEBHOOK_MAX_WEIGH_INS = 20_000;

const openscaleUserNumber = z.number().int().min(0).max(2_147_483_647);

export const openscaleWebhookQuerySchema = z.object({
  user: z.coerce.number().int().min(0).max(2_147_483_647),
});

export const openscaleWeighInSchema = z.object({
  userId: openscaleUserNumber,
  username: z.string().optional().catch(undefined),
  date: isoDateTime(),
  weight: z.number(),
  body_fat: z.number().nullish(),
  water: z.number().nullish(),
  muscle: z.number().nullish(),
  values: z
    .array(
      z.object({
        key: z.string().max(200),
        unit: z.string().max(60).nullish(),
        value: z.number().nullish(),
      }),
    )
    .max(500)
    .nullish(),
});
export type OpenscaleWeighIn = z.infer<typeof openscaleWeighInSchema>;

/**
 * The message around the weigh-ins. Each weigh-in is read on its own
 * (`openscaleWeighInSchema`), so one that cannot be read does not hold up the
 * history it came with.
 */
export const openscaleWebhookSchema = z.discriminatedUnion("event", [
  z.looseObject({
    event: z.enum(["insert", "update"]),
    measurements: z
      .array(z.unknown())
      .min(1)
      .max(OPENSCALE_WEBHOOK_MAX_WEIGH_INS)
      .optional(),
  }),
  z.object({
    event: z.literal("delete"),
    userId: openscaleUserNumber,
    date: isoDateTime(),
  }),
  z.object({ event: z.literal("clear"), userId: openscaleUserNumber }),
  z.object({ event: z.literal("test") }),
]);
export type OpenscaleWebhookMessage = z.infer<typeof openscaleWebhookSchema>;

const count = () => z.number().int().min(0);

/** Counts only: a token that may write reads nothing back. */
export const openscaleWebhookResponseSchema = z.object({
  event: z.enum(["insert", "update", "delete", "clear", "test"]),
  weighIns: count().describe("Weigh-ins of the address's openScale user."),
  otherUsers: count().describe(
    "Weigh-ins, deletions and clears of other openScale users, left out.",
  ),
  inserted: count().describe("Values stored for the first time or again."),
  updated: count().describe("Stored values that changed."),
  unchanged: count().describe("Values that were stored already as sent."),
  duplicates: count().describe(
    "Values the record holds from a CSV import, Health Connect or another source, left as they are.",
  ),
  kept: count().describe(
    "Values the person corrected or deleted in HealthLog, and values kept because openScale's deletions look like a cleared user.",
  ),
  deleted: count().describe("Values removed because openScale removed them."),
  skipped: count().describe(
    "Values and weigh-ins that cannot be stored; sending them again does not help.",
  ),
  skippedByReason: z.record(z.string(), z.number().int()),
});
export type OpenscaleWebhookAnswer = z.infer<
  typeof openscaleWebhookResponseSchema
>;
