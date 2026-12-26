/**
 * The counts the `health_connect.batch` log line carries.
 *
 * `accepted` means "not answered `rejected`", so it also counts items that
 * were skipped or already stored. Beside it the line names every status the
 * batch answers, so a reader can tell a batch that wrote rows from one that
 * changed nothing. The shape is fixed: every status of `HC_ITEM_STATUSES`
 * appears, zero included, so dashboards can rely on the keys.
 */
import type { HcItemResult } from "@/lib/health-connect/batch";
import { ownRecord } from "@/lib/own-key";
import {
  HC_ITEM_STATUSES,
  type HcItemStatus,
} from "@/lib/validations/health-connect-sync";

export interface HcBatchLogCounts {
  byStatus: Record<HcItemStatus, number>;
  /** Skipped items by the batch's own closed reason codes. */
  skippedByReason: Record<string, number>;
  /** Rows not usable inside items of several rows (`refusedRows`). */
  rowsRefused: number;
  /** Stored exercise sessions that lost a part (`omitted`). */
  partsOmitted: number;
}

export function countBatchResults(
  results: readonly Pick<
    HcItemResult,
    "status" | "reason" | "refusedRows" | "omitted"
  >[],
): HcBatchLogCounts {
  const byStatus = Object.fromEntries(
    HC_ITEM_STATUSES.map((s) => [s, 0]),
  ) as Record<HcItemStatus, number>;
  const skippedByReason = ownRecord<number>();
  let rowsRefused = 0;
  let partsOmitted = 0;
  for (const r of results) {
    byStatus[r.status] += 1;
    rowsRefused += r.refusedRows?.count ?? 0;
    if (r.omitted) partsOmitted += 1;
    if (r.status !== "skipped") continue;
    const reason = r.reason ?? "unknown";
    skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
  }
  return { byStatus, skippedByReason, rowsRefused, partsOmitted };
}
