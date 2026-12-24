/**
 * The per-entry answers to a write the batch refuses on purpose, beside
 * `write-measurements.ts`. Each is `skipped`, final for the client.
 */
import { LOWER_THAN_STORED_REASON } from "@/lib/measurements/day-total-replaces";
import { SYNC_EXCLUDED_REASON } from "@/lib/sync-exclusions/filter";

/**
 * The `reason` of a `stats:` write refused because the stored total was
 * computed later than the entry's (`computedAt`).
 */
const STALE_STATS_REASON = "stale" as const;

/**
 * The answer to that write: `skipped`, final like every skip, so an older
 * replay is dropped from the outbox and the newer total stays.
 */
export const STALE_STATS_ENTRY = {
  status: "skipped",
  reason: STALE_STATS_REASON,
} as const;

/** The answer to a total that lowers the stored one without naming it. */
export const LOWER_TOTAL_ENTRY = {
  status: "skipped",
  reason: LOWER_THAN_STORED_REASON,
} as const;

/** The answer to a reading the person keeps out of the integration's sync. */
export const EXCLUDED_ENTRY = {
  status: "skipped",
  reason: SYNC_EXCLUDED_REASON,
} as const;
