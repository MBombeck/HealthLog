import { z } from "zod/v4";

import { isoDateTime } from "@/lib/validations/datetime";
import { DOCUMENT_SOURCE_SYSTEMS } from "@/lib/validations/inbound-documents";

// ── Output schemas ───────────────────────────────────────────────────
// Every field except the presence anchor (`present`) is optional so a grounded
// `{ present: false }` miss and a full hit both conform — the SDK validates the
// returned `structuredContent` against these (ChatGPT Apps-SDK conformance).

export const bandShape = z
  .object({
    low: z.number(),
    high: z.number(),
    unremarkableLow: z
      .number()
      .optional()
      .describe(
        "Resting pulse only: from here up to `low` a value is outside the normal range and still unremarkable. Do not call it low.",
      ),
  })
  .nullable()
  .optional();

/**
 * The shared output shape for the Coach-F1-backed reads (`get_metric_series`,
 * `get_glucose_panel`, `get_sleep`, `get_workouts`, `get_illness_recovery`,
 * `get_cycle`, `get_medication_compliance`, `get_correlations`). The executor
 * returns the grounded `{ present, reason?, data?, grounding? }` contract; `data`
 * is the server-authoritative domain section (its inner shape is the snapshot's,
 * carried opaque here) so both a miss and a full hit validate.
 */
export const coachReadOutput: z.ZodRawShape = {
  present: z.boolean(),
  reason: z.string().optional(),
  data: z.unknown().optional(),
  grounding: z.string().optional(),
  // A miss describes its own scope and, when the record holds rows
  // the window could not reach, what it holds (`CoachToolResult`). The
  // executor has returned both since v1.37; undeclared, they made a strict
  // client refuse every out-of-window read (the #1170 class).
  searchedWindow: z.string().optional(),
  available: z
    .object({
      count: z.number(),
      firstDate: z.string(),
      lastDate: z.string(),
      series: z
        .array(
          z.object({
            series: z.string(),
            unit: z.string().nullable(),
            count: z.number(),
            mean: z.number(),
            min: z.number(),
            max: z.number(),
          }),
        )
        .optional(),
      reachableWithWindow: z.string().nullable(),
    })
    .optional(),
};

/**
 * Optional explicit `{from,to}` ISO date range that the comparison /
 * changepoint reads accept IN PLACE OF one of the five fixed trailing windows.
 * The range is the calendar days the two bounds state, both included (see
 * `date-range.ts`).
 */
export const dateRangeShape = z
  .object({
    from: isoDateTime(),
    to: isoDateTime(),
  })
  .describe(
    "An explicit inclusive date range. Use INSTEAD OF `window` for an arbitrary span (e.g. before vs after a date). Both bounds are ISO-8601 instants and stand for the date they state: the range is the whole days from the first to the last, both included, and nothing outside them. A day is a UTC day, for a daily total (steps, energy, distance) the day on the user's calendar, for sleep the day a night woke on.",
  );

/**
 * One linked record, as `fetch` lists it in `metadata.links` and the lab and
 * medication reads list it (see `record-links.ts`). `id` is one `fetch`
 * accepts; an imported document adds its source system and its id there.
 */
export const recordLinkSchema = z.object({
  id: z.string().nullable(),
  kind: z.enum([
    "visit",
    "condition",
    "document",
    "vaccination",
    "lab",
    "medication",
  ]),
  label: z.string(),
  date: z.string().nullable(),
  sourceSystem: z.enum(DOCUMENT_SOURCE_SYSTEMS).optional(),
  sourceId: z.string().optional(),
});
