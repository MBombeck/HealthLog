import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  measurement: { findFirst: vi.fn() },
  cycleDayLog: { findFirst: vi.fn() },
}));
const modules = vi.hoisted(() => ({ modulesHoldingRecordData: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/modules/domain-data", () => modules);

import type { ComprehensiveOverviewBody } from "../build";
import { overviewHasRecords } from "../has-records";

const body = (over: Partial<ComprehensiveOverviewBody> = {}) =>
  ({
    totalMeasurements: 0,
    moodSummary: null,
    medications: [],
    ...over,
  }) as ComprehensiveOverviewBody;

beforeEach(() => {
  vi.resetAllMocks();
  db.measurement.findFirst.mockResolvedValue(null);
  db.cycleDayLog.findFirst.mockResolvedValue(null);
  modules.modulesHoldingRecordData.mockResolvedValue(new Set());
});

describe("overviewHasRecords", () => {
  it("is false only for a record without a single entry", async () => {
    expect(await overviewHasRecords("u1", body())).toBe(false);
  });

  it("keeps the overview after a pause longer than its window", async () => {
    db.measurement.findFirst.mockResolvedValue({ id: "m1" });
    expect(await overviewHasRecords("u1", body())).toBe(true);
  });

  it("keeps it for a record that holds only lab results or cycle days", async () => {
    modules.modulesHoldingRecordData.mockResolvedValue(new Set(["labs"]));
    expect(await overviewHasRecords("u1", body())).toBe(true);
    modules.modulesHoldingRecordData.mockResolvedValue(new Set());
    db.cycleDayLog.findFirst.mockResolvedValue({ id: "c1" });
    expect(await overviewHasRecords("u1", body())).toBe(true);
  });

  it("asks nothing more while the window has readings", async () => {
    expect(await overviewHasRecords("u1", body({ totalMeasurements: 1 }))).toBe(
      true,
    );
    expect(db.measurement.findFirst).not.toHaveBeenCalled();
  });
});
