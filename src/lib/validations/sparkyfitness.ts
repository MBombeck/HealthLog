/**
 * SparkyFitness read-only nutrition connector validation schemas.
 * Behind the `nutrients` module; every route operates on the caller's own account.
 */
import { z } from "zod/v4";

export const sparkyfitnessConnectSchema = z.strictObject({
  url: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .url()
    .refine((value) => /^https?:\/\//i.test(value), "Use http or https"),
  apiKey: z.string().trim().min(1).max(512),
});

export type SparkyFitnessConnectInput = z.infer<
  typeof sparkyfitnessConnectSchema
>;
