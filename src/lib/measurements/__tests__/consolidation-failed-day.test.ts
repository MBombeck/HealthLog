import { afterEach, describe, expect, it, vi } from "vitest";

const appSettings = vi.hoisted(() => ({
  findUnique: vi.fn(async () => ({ defaultUserTimezone: "UTC" })),
}));
vi.mock("@/lib/db", () => ({ prisma: { appSettings } }));

import {
  failedDayCode,
  runConsolidation,
  type ConsolidationParams,
} from "../consolidation-base";
import type { PerSampleRow } from "../consolidation-tz";
import type { MeasurementType, PrismaClient } from "@/generated/prisma/client";

// #2224: a day whose fold threw was counted and stepped over, and its reason
// went only to the caller's `log`, which the nightly job keeps silent. A day
// that failed on every run looked like a day still waiting. The boundary now
// says it itself, on a line the production build keeps, with a stable code
// and no message: a Prisma message can quote the statement's arguments.

/** Two UTC days of one hourly sample each. */
const ROWS: PerSampleRow[] = [0, 24].map((hour) => ({
  id: `m-${hour}`,
  type: "ACTIVITY_STEPS",
  value: 72,
  measuredAt: new Date(Date.UTC(2026, 0, 1, hour, 30)),
  externalId: `hk-uuid-${hour}`,
}));

function params(
  writeDay: ConsolidationParams<MeasurementType>["writeDay"],
  onBucketError?: ConsolidationParams<MeasurementType>["onBucketError"],
): ConsolidationParams<MeasurementType> {
  const findMany = vi
    .fn()
    .mockResolvedValueOnce(ROWS)
    .mockResolvedValueOnce([]);
  const client = {
    user: {
      findMany: vi.fn().mockResolvedValue([{ id: "user-1", timezone: "UTC" }]),
    },
    measurement: { findMany },
  } as unknown as PrismaClient;
  return {
    pass: "test_pass",
    prismaClient: client,
    options: {},
    types: ["ACTIVITY_STEPS"] as MeasurementType[],
    hkIdentifierForType: () => "HKQuantityTypeIdentifierStepCount",
    dailyStatsExternalId: (hk: string, day: string) => `stats:${hk}:${day}`,
    statsPrefix: "stats:",
    reduce: (rows: readonly PerSampleRow[]) => rows.length,
    buildScanWhere: () => ({}),
    writeDay,
    recordBucket: () => {},
    onBucketError,
  };
}

/** A Prisma-shaped error whose message quotes a health value. */
function limitError(): Error {
  return Object.assign(
    new Error("Invalid invocation: value 72 ... parameter limit exceeded"),
    { name: "PrismaClientKnownRequestError", code: "P2029" },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("failedDayCode", () => {
  it("names a Prisma error by its code and anything else by its class", () => {
    expect(failedDayCode(limitError())).toBe("prisma_p2029");
    expect(failedDayCode(new TypeError("boom"))).toBe("typeerror");
    expect(failedDayCode({ code: "not-a-prisma-code" })).toBe("unknown");
    expect(failedDayCode("text")).toBe("unknown");
  });
});

describe("runConsolidation — a failed day", () => {
  it("leaves a fixed-shape line and the first code, never the message", async () => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    const writeDay = vi
      .fn()
      .mockRejectedValueOnce(limitError())
      .mockResolvedValueOnce({ kind: "written", sourceRowsRemoved: 1 });
    const onBucketError = vi.fn();

    const result = await runConsolidation(params(writeDay, onBucketError));

    expect(writeDay).toHaveBeenCalledTimes(2);
    expect(onBucketError).toHaveBeenCalledTimes(1);
    expect(result.daysFailed).toBe(1);
    expect(result.firstFailureCode).toBe("prisma_p2029");
    const failed = lines.filter((line) => line.includes("failed code="));
    expect(failed).toEqual([
      "[consolidation] pass=test_pass user=user-1 type=ACTIVITY_STEPS day=2026-01-01 failed code=prisma_p2029; raw rows kept, retried next run\n",
    ]);
    expect(failed.join("")).not.toContain("72");
  });

  it("names every failed day, not only the first", async () => {
    const lines: string[] = [];
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });
    const writeDay = vi
      .fn()
      .mockRejectedValueOnce(limitError())
      .mockRejectedValueOnce(new TypeError("boom"));

    const result = await runConsolidation(params(writeDay, vi.fn()));

    expect(result.daysFailed).toBe(2);
    expect(result.firstFailureCode).toBe("prisma_p2029");
    expect(
      lines
        .filter((line) => line.includes("failed code="))
        .map((line) => /day=(\S+) failed code=(\w+)/.exec(line)?.slice(1)),
    ).toEqual([
      ["2026-01-01", "prisma_p2029"],
      ["2026-01-02", "typeerror"],
    ]);
  });

  it("reports nothing when every day folds", async () => {
    const writeDay = vi.fn(async () => ({
      kind: "written" as const,
      sourceRowsRemoved: 1,
    }));
    const result = await runConsolidation(params(writeDay, vi.fn()));
    expect(result.daysFailed).toBe(0);
    expect(result.firstFailureCode).toBeNull();
  });
});
