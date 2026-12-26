import { describe, expect, it } from "vitest";

import { countBatchResults } from "@/lib/health-connect/batch-log";
import type { HcItemResult } from "@/lib/health-connect/batch";
import { HC_ITEM_STATUSES } from "@/lib/validations/health-connect-sync";

function result(status: HcItemResult["status"], reason?: string): HcItemResult {
  return { kind: "record", index: 0, status, reason };
}

describe("countBatchResults", () => {
  it("counts every status, so accepted can be told apart from written", () => {
    const counts = countBatchResults([
      result("inserted"),
      result("inserted"),
      result("updated"),
      result("unchanged"),
      result("unchanged"),
      result("unchanged"),
      result("skipped", "day_logged_elsewhere"),
      result("skipped", "day_logged_elsewhere"),
      result("skipped"),
      result("rejected", "invalid"),
      result("deleted"),
      result("not_found"),
    ]);
    expect(counts.byStatus).toEqual({
      inserted: 2,
      updated: 1,
      unchanged: 3,
      skipped: 3,
      rejected: 1,
      deleted: 1,
      not_found: 1,
    });
    expect(counts.skippedByReason).toEqual({
      day_logged_elsewhere: 2,
      unknown: 1,
    });
  });

  it("adds up the rows refused inside items that landed", () => {
    const refusedRows = { count: 3, reason: "unwritable" };
    const counts = countBatchResults([
      { ...result("inserted"), refusedRows },
      { ...result("updated"), refusedRows },
      result("inserted"),
    ]);
    expect(counts.rowsRefused).toBe(6);
  });

  it("counts the sessions stored without a part", () => {
    const counts = countBatchResults([
      {
        ...result("inserted", "invalid_samples"),
        omitted: ["samples", "route"],
      },
      { ...result("unchanged", "invalid_route"), omitted: ["route"] },
      result("inserted"),
    ]);
    expect(counts.partsOmitted).toBe(2);
    expect(counts.skippedByReason).toEqual({});
  });

  it("keeps every key at zero for an empty batch", () => {
    const counts = countBatchResults([]);
    expect(Object.keys(counts.byStatus).sort()).toEqual(
      [...HC_ITEM_STATUSES].sort(),
    );
    expect(Object.values(counts.byStatus).every((n) => n === 0)).toBe(true);
    expect(counts.skippedByReason).toEqual({});
  });
});
