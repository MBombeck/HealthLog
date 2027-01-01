/**
 * v1.18.1 — user-scoped Biomarker catalog validation.
 *
 * A `Biomarker` defines a lab marker ONCE: canonical name, unit, reference
 * bounds, and an optional context note. Recording a value later is just
 * picking the biomarker — the unit and reference range are resolved
 * server-side from the catalog row, never re-entered (ending the per-row
 * free-text divergence: "LDL" vs "ldl", `mg/dL` vs `mg/dl`).
 *
 * The reference window is the lab/sex/age-dependent "normal" range; the
 * server's neutral range verdict (`classifyReferenceRange`) is computed
 * against these bounds. Both are independently optional (a marker may report
 * only an upper bound, e.g. LDL < 116); when both are present the lower must
 * not exceed the upper.
 */
import { z } from "zod/v4";

import { MARKER_UNIT_LIMIT } from "@/lib/labs/biomarker-units";
import { LAB_UNIT_DESCRIPTION } from "@/lib/labs/dimensionless";

const requiredText = (max: number) => z.string().trim().min(1).max(max);

const lowerBound = z.number().finite().optional();
const upperBound = z.number().finite().optional();

const optionalContext = z
  .string()
  .trim()
  .max(2000)
  .optional()
  // An empty / whitespace-only context normalises to "no context" so a
  // blank field clears rather than stores an empty string.
  .transform((v) => (v && v.length > 0 ? v : undefined));

const optionalPanel = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .optional()
  .or(z.literal("").transform(() => undefined));

/**
 * A further unit a marker takes readings in, with the factor
 * the person set: one `unit` is `factor` of the marker's own unit.
 */
export const markerUnitSchema = z.object({
  unit: requiredText(32).describe(LAB_UNIT_DESCRIPTION),
  factor: z
    .number()
    .finite()
    .positive()
    .max(1e12)
    .describe("How much of the marker's own unit one of this unit is."),
});

export const createBiomarkerSchema = z
  .object({
    name: requiredText(120),
    unit: requiredText(40).describe(LAB_UNIT_DESCRIPTION),
    lowerBound,
    upperBound,
    context: optionalContext,
    panel: optionalPanel,
  })
  .refine(
    (d) =>
      d.lowerBound === undefined ||
      d.upperBound === undefined ||
      d.lowerBound <= d.upperBound,
    {
      message: "lowerBound must not exceed upperBound",
      path: ["lowerBound"],
    },
  );

export type CreateBiomarkerInput = z.infer<typeof createBiomarkerSchema>;

/**
 * Update schema: every field optional (partial edit). `context` / `panel` /
 * a bound accept an explicit `null` to clear the stored value — distinct from
 * an omitted key, which leaves the column untouched.
 */
export const updateBiomarkerSchema = z
  .object({
    name: requiredText(120).optional(),
    unit: requiredText(40).optional().describe(LAB_UNIT_DESCRIPTION),
    lowerBound: lowerBound.or(z.null()),
    upperBound: upperBound.or(z.null()),
    context: optionalContext.or(z.null()),
    panel: optionalPanel.or(z.null()),
    // v1.22 — hide / unhide a marker. An omitted key leaves visibility
    // untouched; `true` drops the marker from the active list + pickers.
    hidden: z.boolean().optional(),
    // v1.43 — the other spellings this marker answers to, as a whole
    // set: what is listed stays or is added, what is not is removed. Omitted
    // leaves them untouched, so an older client's PUT keeps them.
    aliases: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
    // The further units the marker takes readings in, as a
    // whole set like the aliases. Omitted leaves them untouched; a unit
    // change without them drops them, since each factor points into the old
    // unit.
    units: z
      .array(markerUnitSchema)
      .max(MARKER_UNIT_LIMIT)
      .optional()
      .describe(
        "The further units readings may arrive in, each with its factor into the marker's unit. Replaces the whole set.",
      ),
    // What the numbers of this edit are in. The marker may have been given
    // another unit since the editor opened.
    numbersUnit: requiredText(40)
      .optional()
      .describe(
        "The unit `lowerBound` and `upperBound` are in and the factors of `units` point into. Send it with either. When it is not the marker's unit, bounds are converted, or refused with 409 `biomarkers.unit.moved`; factors are refused. Beside a new `unit` it is that one or the one the marker had; without it the bounds are in the new one, except that a bound equal to the stored one, and the other sent with it, is in the old.",
      ),
    // The person's yes to giving a marker without a unit its first
    // unit while numbers are linked: they take it and keep it. Without it the
    // edit is answered 409 `biomarkers.unit.confirmStamp` with the count.
    confirmUnitStamp: z
      .boolean()
      .optional()
      .describe(
        "Confirms that the numeric readings of a marker without a unit take the unit being set, for good.",
      ),
    // The person's yes to changing the unit of a marker with readings. Without
    // it the edit is answered 422 `biomarkers.unit.locked` with the count and
    // an example. `from` is the unit the person saw the question for.
    unitConversion: z
      .object({
        from: requiredText(40).describe("The marker's unit before the change."),
        factor: z
          .number()
          .min(1e-12)
          .max(1e12)
          .optional()
          .describe(
            "How much of the new unit one of the old unit is. Needed only when the refusal said `factorNeeded`.",
          ),
      })
      .optional()
      .describe(
        "Confirms that every stored value of the marker is converted into the `unit` being set, together with its reference range and further units. Not together with `units`.",
      ),
  })
  .refine((d) => d.unitConversion === undefined || d.units === undefined, {
    message: "units cannot be sent with unitConversion",
    path: ["units"],
  })
  .refine(
    (d) =>
      d.lowerBound === undefined ||
      d.lowerBound === null ||
      d.upperBound === undefined ||
      d.upperBound === null ||
      d.lowerBound <= d.upperBound,
    {
      message: "lowerBound must not exceed upperBound",
      path: ["lowerBound"],
    },
  );

export type UpdateBiomarkerInput = z.infer<typeof updateBiomarkerSchema>;
