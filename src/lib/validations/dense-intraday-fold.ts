/**
 * 1.51 — the dense intraday fold setting (Admin › System status, the server
 * setup's data step). The shape is the admin console's own and stays out of
 * the published API description, like every admin route.
 */
import { z } from "zod/v4";

import {
  DENSE_INTRADAY_FOLD_DAY_CHOICES,
  type DenseIntradayFoldPolicy,
} from "@/lib/measurements/dense-intraday-fold-choices";
import type { DenseIntradayFoldEstimate } from "@/lib/admin/dense-intraday-fold-estimate";

export const denseIntradayFoldUpdateSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    days: z
      .union(DENSE_INTRADAY_FOLD_DAY_CHOICES.map((days) => z.literal(days)))
      .optional(),
  })
  .refine((value) => value.enabled !== undefined || value.days !== undefined, {
    message: "Send enabled, days or both",
  });

export type DenseIntradayFoldUpdate = z.infer<
  typeof denseIntradayFoldUpdateSchema
>;

/** What `GET /api/admin/dense-intraday-fold` answers. */
export interface DenseIntradayFoldState extends DenseIntradayFoldPolicy {
  /** Null on a write's answer, and when the count did not finish in time. */
  estimate: DenseIntradayFoldEstimate | null;
}
