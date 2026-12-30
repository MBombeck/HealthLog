/**
 * v1.4.25 — Zod validators for the side-effect API surface.
 *
 * The category supplied on the wire is sanity-checked against the
 * authoritative entry → category mapping in `./taxonomy.ts`; on
 * mismatch the route returns 422. This means a client cannot
 * accidentally (or maliciously) write a NAUSEA row stamped with the
 * INJECTION_SITE category and confuse the Coach aggregator.
 *
 * Severity is bounded 1-5 — the same range as the DB-level CHECK
 * constraint. Notes are
 * capped to 280 chars (the chat-bubble length budget the timeline
 * renders inside).
 */

import { z } from "zod/v4";

import { MedicationSideEffectEntry } from "@/generated/prisma/client";
import { SIDE_EFFECT_NOTE_MAX } from "@/lib/medications/side-effects/taxonomy";
import { isoDateTime } from "@/lib/validations/datetime";

/**
 * v1.4.25 (code-M6) — `category` was dropped from the wire
 * schema. The route now derives the canonical category from `entry`
 * via `categoryForEntry`. Older clients that still send `category` see
 * it silently ignored (Zod strips unknown fields by default), and the
 * row lands with the correct mapping regardless. No iOS DTO consumes
 * the old shape, so this is backwards-compatible without a versioned
 * envelope.
 */
export const createSideEffectSchema = z.object({
  entry: z.nativeEnum(MedicationSideEffectEntry),
  severity: z.number().int().min(1).max(5),
  occurredAt: isoDateTime()
    .transform((s) => new Date(s))
    .optional(),
  notes: z.string().max(SIDE_EFFECT_NOTE_MAX).nullable().optional(),
});

export const listSideEffectsSchema = z.object({
  from: isoDateTime()
    .transform((s) => new Date(s))
    .optional(),
  to: isoDateTime()
    .transform((s) => new Date(s))
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
});
