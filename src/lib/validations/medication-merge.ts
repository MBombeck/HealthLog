import { z } from "zod/v4";

/** #2247: which medication an Apple Health one is, as the person confirmed. */
export const mergeMedicationSchema = z
  .object({
    into: z
      .string()
      .min(1)
      .max(64)
      .describe("The medication that stays, one of the served `candidates`."),
    expected: z
      .object({
        moved: z.number().int().nonnegative(),
        joined: z.number().int().nonnegative(),
      })
      .describe(
        "The counts of the preview the person confirmed. When the doses changed since, nothing is written and the answer is 409 `medications.merge.changed`.",
      ),
  })
  .meta({ id: "MergeMedicationInput" });

export const mergeMedicationQuerySchema = z.object({
  into: z.string().min(1).max(64).optional(),
});
