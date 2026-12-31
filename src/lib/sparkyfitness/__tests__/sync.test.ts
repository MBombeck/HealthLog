import { beforeEach, describe, expect, it, vi } from "vitest";

const isModuleEnabledMock = vi.fn();
const getCredsMock = vi.fn();
const resolveTimezoneMock = vi.fn();
const isReauthRequiredMock = vi.fn();
const recordSyncSuccessMock = vi.fn();
const recordSyncFailureMock = vi.fn();
const invalidateUserHealthContextMock = vi.fn();
const fetchFoodEntriesRangeMock = vi.fn();
const fetchCustomNutrientUnitsMock = vi.fn();
const fetchWaterIntakeDayMock = vi.fn();
const writeMealsMock = vi.fn();
const deleteMealsByExternalIdMock = vi.fn();
const writeNutrientDayTotalsMock = vi.fn();

const mealEntryFindManyMock = vi.fn();
// The look for an earlier stamp of the account (`adopt-stamp.ts`) finds none
// here; `tests/integration/sparkyfitness-sync.test.ts` covers it.
const mealFindMany = async (args: { distinct?: unknown }) =>
  args.distinct ? [] : mealEntryFindManyMock(args);
const nutrientIntakeDayFindManyMock = vi.fn();
const userUpdateMock = vi.fn();

const mockTx = {
  mealEntry: {
    findMany: (args: { distinct?: unknown }) => mealFindMany(args),
  },
  nutrientIntakeDay: {
    findMany: (...args: unknown[]) => nutrientIntakeDayFindManyMock(...args),
  },
};

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { updateMany: (...args: unknown[]) => userUpdateMock(...args) },
    mealEntry: {
      findMany: (args: { distinct?: unknown }) => mealFindMany(args),
    },
    nutrientIntakeDay: {
      findMany: (...args: unknown[]) => nutrientIntakeDayFindManyMock(...args),
    },
    $transaction: async (fn: (tx: typeof mockTx) => Promise<unknown>) =>
      fn(mockTx),
  },
}));

vi.mock("@/lib/export/restore-lock", () => ({
  underMeasurementLock: async (
    _db: unknown,
    _userId: string,
    fn: (tx: typeof mockTx) => Promise<unknown>,
  ) => fn(mockTx),
}));

vi.mock("@/lib/modules/gate", () => ({
  isModuleEnabled: (...args: unknown[]) => isModuleEnabledMock(...args),
}));

vi.mock("@/lib/tz/resolver", () => ({
  resolveUserTimezone: (...args: unknown[]) => resolveTimezoneMock(...args),
}));

vi.mock("@/lib/cache/invalidate", () => ({
  invalidateUserHealthContext: (...args: unknown[]) =>
    invalidateUserHealthContextMock(...args),
}));

vi.mock("@/lib/integrations/status", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/integrations/status")>();
  return {
    ...actual,
    isReauthRequired: (...args: unknown[]) => isReauthRequiredMock(...args),
    recordSyncSuccess: (...args: unknown[]) => recordSyncSuccessMock(...args),
    recordSyncFailure: (...args: unknown[]) => recordSyncFailureMock(...args),
  };
});

vi.mock("@/lib/nutrition/meals/write", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/nutrition/meals/write")>();
  return {
    ...actual,
    writeMeals: (...args: unknown[]) => writeMealsMock(...args),
    deleteMealsByExternalId: (...args: unknown[]) =>
      deleteMealsByExternalIdMock(...args),
  };
});

vi.mock("@/lib/nutrients/day-total-write", () => ({
  writeNutrientDayTotals: (...args: unknown[]) =>
    writeNutrientDayTotalsMock(...args),
}));

vi.mock("../credentials", () => ({
  getUserSparkyFitnessCredentials: (...args: unknown[]) =>
    getCredsMock(...args),
}));

vi.mock("../client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../client")>();
  return {
    ...actual,
    fetchFoodEntriesRange: (...args: unknown[]) =>
      fetchFoodEntriesRangeMock(...args),
    fetchCustomNutrientUnits: (...args: unknown[]) =>
      fetchCustomNutrientUnitsMock(...args),
    fetchWaterIntakeDay: (...args: unknown[]) =>
      fetchWaterIntakeDayMock(...args),
  };
});

import { foldNutrientDay } from "@/lib/nutrients/day-total";
import { NUTRIENT_SOURCE } from "@/lib/nutrients/sources";
import { MEAL_SOURCE } from "@/lib/nutrition/meals/shared";
import { SparkyFitnessApiError, SparkyFitnessPolicyError } from "../client";
import {
  planSparkySyncWindow,
  splitRangeByMonth,
  syncUserSparkyFitness,
} from "../sync";

const NOW = new Date("2026-04-15T10:00:00.000Z");

beforeEach(() => {
  vi.resetAllMocks();
  isModuleEnabledMock.mockResolvedValue(true);
  resolveTimezoneMock.mockResolvedValue("Europe/Berlin");
  isReauthRequiredMock.mockResolvedValue(false);
  getCredsMock.mockResolvedValue({
    baseUrl: "https://sparky.example.com",
    apiKey: "sf-key",
    lastFullSyncAt: new Date("2026-04-15T06:00:00.000Z"),
  });
  mealEntryFindManyMock.mockResolvedValue([]);
  nutrientIntakeDayFindManyMock.mockResolvedValue([]);
  writeMealsMock.mockResolvedValue([]);
  deleteMealsByExternalIdMock.mockResolvedValue(new Map());
  writeNutrientDayTotalsMock.mockResolvedValue({
    inserted: 0,
    updated: 0,
    statuses: [],
  });
  fetchWaterIntakeDayMock.mockResolvedValue(null);
  fetchCustomNutrientUnitsMock.mockResolvedValue(new Map());
});

describe("custom nutrient units", () => {
  it("leaves stored meals alone when the units cannot be read", async () => {
    fetchCustomNutrientUnitsMock.mockRejectedValue(
      new SparkyFitnessApiError("SparkyFitness responded 500", 500),
    );
    const result = await syncUserSparkyFitness("user-1", { now: NOW });
    expect(result.failed).toBe(true);
    expect(fetchFoodEntriesRangeMock).not.toHaveBeenCalled();
    expect(writeMealsMock).not.toHaveBeenCalled();
    expect(deleteMealsByExternalIdMock).not.toHaveBeenCalled();
  });

  it("hands the units to every food read", async () => {
    const units = new Map([["magnesium", "mg"]]);
    fetchCustomNutrientUnitsMock.mockResolvedValue(units);
    fetchFoodEntriesRangeMock.mockResolvedValue({
      entries: [],
      seenExternalIds: new Set(),
      skippedInvalidServing: 0,
      skippedInvalidRow: 0,
    });
    await syncUserSparkyFitness("user-1", { now: NOW });
    expect(fetchFoodEntriesRangeMock).toHaveBeenCalled();
    for (const call of fetchFoodEntriesRangeMock.mock.calls) {
      expect(call[5]).toBe(units);
    }
  });
});

describe("window planning — 90-day month-by-month vs 14-day incremental", () => {
  it("splits a 90-day range into contiguous calendar-month chunks", () => {
    const chunks = splitRangeByMonth("2026-01-16", "2026-04-15");
    expect(chunks).toEqual([
      { from: "2026-01-16", to: "2026-01-31" },
      { from: "2026-02-01", to: "2026-02-28" },
      { from: "2026-03-01", to: "2026-03-31" },
      { from: "2026-04-01", to: "2026-04-15" },
    ]);
  });

  it("plans 90 days on first sync, 14 days within 24h, and 90 days again after 24h", () => {
    const first = planSparkySyncWindow(null, "Europe/Berlin", NOW);
    expect(first.isFullPass).toBe(true);
    expect(first.fromDate).toBe("2026-01-16");
    expect(first.toDate).toBe("2026-04-15");
    expect(first.chunks).toHaveLength(4);

    const recent = planSparkySyncWindow(
      new Date("2026-04-15T06:00:00.000Z"),
      "Europe/Berlin",
      NOW,
    );
    expect(recent.isFullPass).toBe(false);
    expect(recent.fromDate).toBe("2026-04-02");
    expect(recent.toDate).toBe("2026-04-15");
    expect(recent.chunks).toEqual([{ from: "2026-04-02", to: "2026-04-15" }]);

    const dailyFull = planSparkySyncWindow(
      new Date("2026-04-14T09:59:59.000Z"),
      "Europe/Berlin",
      NOW,
    );
    expect(dailyFull.isFullPass).toBe(true);
    expect(dailyFull.chunks).toHaveLength(4);
  });
});

describe("syncUserSparkyFitness — first sync, correction, deletion, failure safety, water", () => {
  it("runs month-by-month 90-day pass on first sync and stamps sparkyfitnessLastFullSyncAt", async () => {
    getCredsMock.mockResolvedValue({
      baseUrl: "https://sparky.example.com",
      apiKey: "sf-key",
      lastFullSyncAt: null,
      storedUrl: "sealed-url",
    });
    fetchFoodEntriesRangeMock.mockResolvedValue({
      entries: [],
      seenExternalIds: new Set(),
      skippedInvalidServing: 0,
      skippedInvalidRow: 0,
    });

    const result = await syncUserSparkyFitness("user-1", { now: NOW });

    expect(result.isFullPass).toBe(true);
    expect(result.failed).toBe(false);
    expect(fetchFoodEntriesRangeMock).toHaveBeenCalledTimes(4);
    expect(
      fetchFoodEntriesRangeMock.mock.calls.map((c) => [c[1], c[2]]),
    ).toEqual([
      ["2026-01-16", "2026-01-31"],
      ["2026-02-01", "2026-02-28"],
      ["2026-03-01", "2026-03-31"],
      ["2026-04-01", "2026-04-15"],
    ]);
    expect(userUpdateMock).toHaveBeenCalledWith({
      where: { id: "user-1", sparkyfitnessUrlEncrypted: "sealed-url" },
      data: { sparkyfitnessLastFullSyncAt: NOW },
    });
    expect(recordSyncSuccessMock).toHaveBeenCalledWith(
      "user-1",
      "sparkyfitness",
    );
  });

  it("writes corrected meals through writeMeals and recomputes day totals through writeNutrientDayTotals", async () => {
    const correctedAt = new Date("2026-04-14T10:00:00.000Z");
    const previousAt = new Date("2026-04-13T10:00:00.000Z");

    fetchFoodEntriesRangeMock.mockResolvedValueOnce({
      entries: [
        {
          externalId: "sf:10",
          occurredAt: correctedAt,
          endedAt: null,
          name: "Corrected lunch",
          mealType: "lunch",
          nutrients: {
            energy: { amount: 650, unit: "kcal" },
            protein: { amount: 42, unit: "g" },
          },
          sourceApp: null,
        },
      ],
      seenExternalIds: new Set(["sf:10"]),
      skippedInvalidServing: 0,
      skippedInvalidRow: 0,
    });

    writeMealsMock.mockResolvedValueOnce([
      {
        index: 0,
        status: "updated",
        id: "meal-1",
        state: "st-1",
        previousOccurredAt: previousAt,
      },
    ]);

    // 1st mealEntry.findMany -> live rows in window (for deletion diff)
    // 2nd mealEntry.findMany -> live rows for recomputing meal day totals
    mealEntryFindManyMock
      .mockResolvedValueOnce([{ externalId: "sf:10" }])
      .mockResolvedValueOnce([
        {
          occurredAt: correctedAt,
          nutrients: { energy: 650, protein: 42 },
        },
      ]);

    // Old day 2026-04-13 still had energy=500 stored; must now be removed.
    nutrientIntakeDayFindManyMock.mockResolvedValueOnce([
      { day: "2026-04-13", nutrient: "energy", amount: 500 },
      { day: "2026-04-14", nutrient: "energy", amount: 500 },
    ]);
    writeNutrientDayTotalsMock.mockResolvedValueOnce({
      inserted: 1,
      updated: 2,
      statuses: [
        { index: 0, status: "updated" },
        { index: 1, status: "updated" },
        { index: 2, status: "inserted" },
      ],
    });

    const result = await syncUserSparkyFitness("user-1", { now: NOW });

    expect(result.failed).toBe(false);
    expect(result.updated).toBe(1);
    expect(result.deletedMeals).toBe(0);
    expect(writeMealsMock).toHaveBeenCalledWith(
      expect.anything(),
      "user-1",
      MEAL_SOURCE.SPARKYFITNESS,
      expect.arrayContaining([
        expect.objectContaining({ externalId: "sf:10" }),
      ]),
      expect.objectContaining({ onFailure: "throw" }),
    );
    expect(deleteMealsByExternalIdMock).not.toHaveBeenCalled();

    const dayTotalEntries = writeNutrientDayTotalsMock.mock
      .calls[0]![2] as Array<{
      day: string;
      nutrient: string;
      amount: number;
      removes?: boolean;
    }>;
    expect(writeNutrientDayTotalsMock.mock.calls[0]![1]).toBe(
      NUTRIENT_SOURCE.SPARKYFITNESS,
    );
    expect(dayTotalEntries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          day: "2026-04-13",
          nutrient: "energy",
          amount: 0,
          removes: true,
        }),
        expect.objectContaining({
          day: "2026-04-14",
          nutrient: "energy",
          amount: 650,
        }),
        expect.objectContaining({
          day: "2026-04-14",
          nutrient: "protein",
          amount: 42,
        }),
      ]),
    );
    expect(invalidateUserHealthContextMock).toHaveBeenCalledWith("user-1");
  });

  it("deletes missing rows from a complete valid window with source deletion semantics and leaves person-deleted meals alone", async () => {
    fetchFoodEntriesRangeMock.mockResolvedValueOnce({
      entries: [
        {
          externalId: "sf:person-deleted",
          occurredAt: new Date("2026-04-12T10:00:00.000Z"),
          endedAt: null,
          name: "Deleted in HealthLog",
          mealType: "lunch",
          nutrients: { energy: { amount: 400, unit: "kcal" } },
          sourceApp: null,
        },
      ],
      seenExternalIds: new Set(["sf:person-deleted"]),
      skippedInvalidServing: 0,
      skippedInvalidRow: 0,
    });

    // Writer refuses to resurrect a meal the person deleted in HealthLog.
    writeMealsMock.mockResolvedValueOnce([
      { index: 0, status: "skipped", reason: "deleted" },
    ]);

    // DB has one live meal sf:gone that is no longer in the upstream window.
    mealEntryFindManyMock
      .mockResolvedValueOnce([{ externalId: "sf:gone" }])
      .mockResolvedValueOnce([]);
    deleteMealsByExternalIdMock.mockResolvedValueOnce(
      new Map([["sf:gone", new Date("2026-04-11T10:00:00.000Z")]]),
    );
    nutrientIntakeDayFindManyMock.mockResolvedValueOnce([
      { day: "2026-04-11", nutrient: "energy", amount: 520 },
    ]);
    writeNutrientDayTotalsMock.mockResolvedValueOnce({
      inserted: 0,
      updated: 1,
      statuses: [{ index: 0, status: "updated" }],
    });

    const result = await syncUserSparkyFitness("user-1", { now: NOW });

    expect(result.failed).toBe(false);
    expect(result.deletedMeals).toBe(1);
    expect(deleteMealsByExternalIdMock).toHaveBeenCalledWith(
      mockTx,
      "user-1",
      MEAL_SOURCE.SPARKYFITNESS,
      ["sf:gone"],
      NOW,
    );
    // Day total for the deleted meal drops to 0 and is removed.
    const entries = writeNutrientDayTotalsMock.mock.calls[0]![2] as Array<{
      day: string;
      nutrient: string;
      removes?: boolean;
    }>;
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          day: "2026-04-11",
          nutrient: "energy",
          removes: true,
        }),
      ]),
    );
  });

  it("never deletes anything when a food-entries read fails, is truncated, or is malformed", async () => {
    for (const err of [
      new SparkyFitnessApiError("HTTP 500", 500, "http"),
      new SparkyFitnessApiError("Oversized", null, "oversized"),
      new SparkyFitnessApiError("Bad JSON", null, "invalid_json"),
      new SparkyFitnessApiError("Not an array", null, "invalid_payload"),
    ]) {
      vi.clearAllMocks();
      isModuleEnabledMock.mockResolvedValue(true);
      resolveTimezoneMock.mockResolvedValue("Europe/Berlin");
      isReauthRequiredMock.mockResolvedValue(false);
      getCredsMock.mockResolvedValue({
        baseUrl: "https://sparky.example.com",
        apiKey: "sf-key",
        lastFullSyncAt: null,
      });
      fetchFoodEntriesRangeMock.mockRejectedValue(err);
      fetchWaterIntakeDayMock.mockResolvedValue(null);

      const result = await syncUserSparkyFitness("user-1", { now: NOW });

      expect(result.failed).toBe(true);
      expect(result.deletedMeals).toBe(0);
      expect(writeMealsMock).not.toHaveBeenCalled();
      expect(deleteMealsByExternalIdMock).not.toHaveBeenCalled();
      expect(writeNutrientDayTotalsMock).not.toHaveBeenCalled();
      expect(userUpdateMock).not.toHaveBeenCalled();
      expect(recordSyncSuccessMock).not.toHaveBeenCalled();
      expect(recordSyncFailureMock).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user-1",
          integration: "sparkyfitness",
        }),
      );
    }
  });

  it("writes water day totals, removes on 0 ml, and leaves failed or 404 days untouched", async () => {
    fetchFoodEntriesRangeMock.mockResolvedValueOnce({
      entries: [],
      seenExternalIds: new Set(),
      skippedInvalidServing: 0,
      skippedInvalidRow: 0,
    });
    fetchWaterIntakeDayMock.mockImplementation(async (_conn, day: string) => {
      if (day === "2026-04-15") return 2250;
      if (day === "2026-04-14") return 0;
      if (day === "2026-04-13") {
        throw new SparkyFitnessApiError("malformed", null, "invalid_payload");
      }
      return null; // 404
    });

    // 1st call: meal day totals query -> empty
    // 2nd call: water day totals query -> 2026-04-14 and 2026-04-13 have prior water
    nutrientIntakeDayFindManyMock
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { day: "2026-04-14", amount: 1500 },
        { day: "2026-04-13", amount: 1800 },
        { day: "2026-04-12", amount: 1000 },
      ]);

    writeNutrientDayTotalsMock.mockResolvedValueOnce({
      inserted: 1,
      updated: 1,
      statuses: [
        { index: 0, status: "updated" },
        { index: 1, status: "inserted" },
      ],
    });

    const result = await syncUserSparkyFitness("user-1", { now: NOW });

    expect(result.failed).toBe(true);
    expect(result.waterDaysWritten).toBe(2);
    const written = writeNutrientDayTotalsMock.mock.calls[0]![2] as Array<{
      day: string;
      nutrient: string;
      amount: number;
      removes?: boolean;
    }>;
    expect(written).toEqual([
      expect.objectContaining({
        day: "2026-04-14",
        nutrient: "water",
        amount: 0,
        removes: true,
      }),
      expect.objectContaining({
        day: "2026-04-15",
        nutrient: "water",
        amount: 2250,
      }),
    ]);
    // 2026-04-13 (failed) and 2026-04-12 (404) are never touched or deleted.
    expect(written.map((w) => w.day)).not.toContain("2026-04-13");
    expect(written.map((w) => w.day)).not.toContain("2026-04-12");
  });

  it("aborts and records persistent failure on unapproved private origin without deleting anything", async () => {
    fetchFoodEntriesRangeMock.mockRejectedValueOnce(
      new SparkyFitnessPolicyError("private_origin_not_approved"),
    );

    await expect(
      syncUserSparkyFitness("user-1", { now: NOW }),
    ).rejects.toBeInstanceOf(SparkyFitnessPolicyError);

    expect(deleteMealsByExternalIdMock).not.toHaveBeenCalled();
    expect(recordSyncFailureMock).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "user-1",
        integration: "sparkyfitness",
        kind: "persistent",
        errorCode: "private_origin_not_approved",
      }),
    );
  });

  it("applies the largest day-total source rule with Apple Health and Health Connect", () => {
    const folded = foldNutrientDay([
      { source: NUTRIENT_SOURCE.SPARKYFITNESS, amount: 2100 },
      { source: NUTRIENT_SOURCE.APPLE_HEALTH, amount: 1850 },
      { source: NUTRIENT_SOURCE.HEALTH_CONNECT, amount: 1900 },
      { source: NUTRIENT_SOURCE.MANUAL, amount: 250 },
      { source: NUTRIENT_SOURCE.SUPPLEMENT, amount: 100 },
    ]);
    // Largest of (2100, 1850, 1900) = 2100, plus additive MANUAL (250) + SUPPLEMENT (100)
    expect(folded.total).toBe(2450);
    expect(folded.bySource[NUTRIENT_SOURCE.SPARKYFITNESS]).toBe(2100);
    expect(folded.bySource[NUTRIENT_SOURCE.APPLE_HEALTH]).toBeUndefined();
    expect(folded.bySource[NUTRIENT_SOURCE.HEALTH_CONNECT]).toBeUndefined();
    expect(folded.bySource[NUTRIENT_SOURCE.MANUAL]).toBe(250);
    expect(folded.bySource[NUTRIENT_SOURCE.SUPPLEMENT]).toBe(100);
  });
});
