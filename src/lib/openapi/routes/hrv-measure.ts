import { z } from "zod/v4";
import { HRV_MEASURES } from "@/lib/measurements/hrv-measure";

/**
 * The account's HRV measure as the server resolved it
 * (`readPrimaryHrvMeasure`); shared by every read that carries it.
 */
export const hrvMeasureSchema = z
  .enum(HRV_MEASURES)
  .nullable()
  .describe(
    "The account's heart-rate-variability measure, resolved on the server: `HRV_RMSSD` whenever the account has any live RMSSD reading, `HEART_RATE_VARIABILITY` (SDNN) only without, null with neither. No time window. With the recovery module off, RMSSD counts only for an account that has no SDNN at all, because the summaries hide RMSSD then. Every HRV surface (summary, assessment, tile, trend chart, source link) leads with this measure and charts the other one apart, never the two in one figure. Clients read it and never pick a measure from the summaries themselves.",
  );
