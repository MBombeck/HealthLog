/**
 * Pins the safety contract of `replaceStaleGoogleHealthSleep` — the
 * replace-by-window cleanup that keeps a re-scored Google night from
 * double-counting. The query MUST be tightly bounded: only LIVE
 * `GOOGLE_HEALTH` `SLEEP_DURATION` rows, only inside the session window, and
 * NEVER a row in the fresh keep-set. A session with no window is skipped
 * entirely (nothing to clean, and an unbounded delete would be data loss).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { updateManyMock, findManyMock, afterWrite } = vi.hoisted(() => ({
  updateManyMock: vi.fn(async () => ({ count: 0 })),
  findManyMock: vi.fn(),
  afterWrite: vi.fn(async () => ({ rollupFailed: false })),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    measurement: { updateMany: updateManyMock, findMany: findManyMock },
  },
}));
vi.mock("@/lib/integrations/sync-kit/after-write", () => ({
  afterProviderWrite: afterWrite,
}));
vi.mock("@/lib/crypto", () => ({ encrypt: vi.fn(), decrypt: vi.fn() }));
vi.mock("@/lib/integrations/status", () => ({
  toFailureKind: (kind: string) => kind,
  isReauthRequired: vi.fn(async () => false),
  recordSyncFailure: vi.fn(async () => {}),
  recordSyncSuccess: vi.fn(async () => {}),
}));
vi.mock("@/lib/rollups/measurement-rollups", () => ({
  collapseToTypeDayKeys: vi.fn(() => []),
  recomputeBucketsForMeasurement: vi.fn(async () => {}),
  recomputeUserRollups: vi.fn(async () => {}),
}));
vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn(async () => {}),
}));
vi.mock("../credentials", () => ({
  getUserGoogleHealthCredentials: vi.fn(async () => null),
}));
vi.mock("../oauth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../oauth")>();
  return {
    ...actual,
    googleHealthOAuth: { ...actual.googleHealthOAuth, refresh: vi.fn() },
  };
});

import { replaceStaleGoogleHealthSleep } from "../sync-core";

const STALE = {
  type: "SLEEP_DURATION",
  measuredAt: new Date("2026-06-02T01:00:00.000Z"),
};

beforeEach(() => {
  vi.clearAllMocks();
  updateManyMock.mockResolvedValue({ count: 1 });
  findManyMock.mockResolvedValue([STALE]);
});

describe("replaceStaleGoogleHealthSleep — bounded replace-by-window", () => {
  it("soft-deletes only live GOOGLE_HEALTH sleep rows in the window, excluding the fresh set", async () => {
    const windowStart = new Date("2026-06-01T22:30:00.000Z");
    const windowEnd = new Date("2026-06-02T06:30:00.000Z");
    const keepIds = ["anchor:sleep:a", "anchor:sleep:b"];

    const removed = await replaceStaleGoogleHealthSleep("user-1", [
      { windowStart, windowEnd, keepIds },
    ]);

    expect(removed).toBe(1);
    expect(updateManyMock).toHaveBeenCalledTimes(1);
    const arg = (updateManyMock.mock.calls[0]! as unknown[])[0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(arg.where).toEqual({
      userId: "user-1",
      source: "GOOGLE_HEALTH",
      type: "SLEEP_DURATION",
      deletedAt: null,
      measuredAt: { gte: windowStart, lte: windowEnd },
      externalId: { notIn: keepIds },
    });
    // A soft delete — the row is tombstoned, never hard-removed.
    expect(arg.data).toHaveProperty("deletedAt");
    expect(arg.data.deletedAt).toBeInstanceOf(Date);
    expect(arg.data.syncVersion).toEqual({ increment: 1 });
    // The night is refolded for the removal alone: the segments that stay
    // are unchanged, so no write follows that would do it.
    expect(afterWrite).toHaveBeenCalledWith({
      userId: "user-1",
      provider: "google-health",
      touched: [STALE],
    });
  });

  it("leaves the refold of a full backfill to its end, and does nothing for a clean night", async () => {
    const night = {
      windowStart: new Date("2026-06-01T22:00:00.000Z"),
      windowEnd: new Date("2026-06-02T06:00:00.000Z"),
      keepIds: ["anchor:sleep:a"],
    };
    await replaceStaleGoogleHealthSleep("user-1", [night], {
      deferRollup: true,
    });
    expect(updateManyMock).toHaveBeenCalledTimes(1);
    findManyMock.mockResolvedValue([]);
    await replaceStaleGoogleHealthSleep("user-1", [night]);
    expect(updateManyMock).toHaveBeenCalledTimes(1);
    expect(afterWrite).not.toHaveBeenCalled();
  });

  it("skips a session with a null window (never issues an unbounded delete)", async () => {
    await replaceStaleGoogleHealthSleep("user-1", [
      { windowStart: null, windowEnd: null, keepIds: ["x"] },
      {
        windowStart: new Date("2026-06-01T22:00:00.000Z"),
        windowEnd: new Date("2026-06-02T06:00:00.000Z"),
        keepIds: [],
      },
    ]);
    // Both sessions are unsafe to clean (no window, or no fresh ids to keep) —
    // neither may issue a delete.
    expect(updateManyMock).not.toHaveBeenCalled();
  });

  it("never fails the sync when the cleanup query throws", async () => {
    updateManyMock.mockRejectedValueOnce(new Error("db down"));
    await expect(
      replaceStaleGoogleHealthSleep("user-1", [
        {
          windowStart: new Date("2026-06-01T22:00:00.000Z"),
          windowEnd: new Date("2026-06-02T06:00:00.000Z"),
          keepIds: ["anchor:sleep:a"],
        },
      ]),
    ).resolves.toBe(0);
  });
});
