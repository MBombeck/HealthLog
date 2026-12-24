/**
 * The clean-up of relayed copies is optional, the refold is not: a failed
 * clean-up must not leave the charts on the buckets from before the import.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    measurement: { findMany: vi.fn(), updateMany: vi.fn() },
  },
}));
vi.mock("@/lib/rollups/measurement-rollups", () => ({
  recomputeUserRollups: vi.fn(async () => undefined),
  ROLLUP_FOLD_WINDOW_MS: 400 * 86_400_000,
}));
vi.mock("@/lib/cache/invalidate", () => ({
  invalidateUserMeasurements: vi.fn(),
}));
vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn(async () => undefined),
}));

import { prisma } from "@/lib/db";
import { recomputeUserRollups } from "@/lib/rollups/measurement-rollups";

import { afterBulkImport } from "../import-tail";

const span = () => {
  const at = new Date(Date.now() - 86_400_000).toISOString();
  return { measuredSpan: { from: at, to: at }, perType: {} };
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("afterBulkImport", () => {
  it("refolds the import when tidying the relayed copies fails", async () => {
    vi.mocked(prisma.measurement.findMany).mockRejectedValue(
      new Error("canceling statement due to statement timeout"),
    );
    await expect(afterBulkImport("u1", span(), "test")).resolves.toEqual({
      rollupFailed: false,
    });
    expect(prisma.measurement.findMany).toHaveBeenCalled();
    expect(recomputeUserRollups).toHaveBeenCalledTimes(1);
  });

  it("reports a failed refold", async () => {
    vi.mocked(prisma.measurement.findMany).mockResolvedValue([]);
    vi.mocked(recomputeUserRollups).mockRejectedValueOnce(new Error("fold"));
    await expect(afterBulkImport("u1", span(), "test")).resolves.toEqual({
      rollupFailed: true,
    });
  });
});
