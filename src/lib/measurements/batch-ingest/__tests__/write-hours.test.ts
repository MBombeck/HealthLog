import { beforeEach, describe, expect, it, vi } from "vitest";

vi.unmock("@/lib/sync-exclusions/filter");

const rules = vi.hoisted(() => ({
  rows: [] as Array<{
    user_id: string;
    source: string;
    type: string;
    from_at: Date | null;
    to_at: Date | null;
  }>,
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $queryRawUnsafe: vi.fn(async () => rules.rows),
  },
}));

vi.mock("@/lib/measurements/intraday-hour-buckets", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/measurements/intraday-hour-buckets")
    >();
  return {
    ...actual,
    writeHourBuckets: vi.fn(
      async (_db: unknown, _u: string, _tz: string, writes: unknown[]) =>
        new Map(
          (writes as Array<{ index: number }>).map((w) => [
            w.index,
            "inserted" as const,
          ]),
        ),
    ),
  };
});

import {
  writeHourBuckets,
  type HourBucketEntry,
} from "@/lib/measurements/intraday-hour-buckets";

import type { EntryResult } from "../entries";
import { writeBatchHours } from "../write-hours";

const hour = (
  index: number,
  type: HourBucketEntry["type"],
  h: number,
): HourBucketEntry => ({
  index,
  type,
  hkIdentifier:
    type === "ACTIVITY_STEPS"
      ? "HKQuantityTypeIdentifierStepCount"
      : "HKQuantityTypeIdentifierFlightsClimbed",
  dateKey: "2026-06-11",
  hour: h,
  value: 100,
  startMs: Date.UTC(2026, 5, 11, h - 2),
});

function run(hourWrites: HourBucketEntry[]) {
  const results: EntryResult[] = [];
  return writeBatchHours({
    userId: "user-1",
    hourWrites,
    accountTz: "Europe/Berlin",
    results,
    processed: hourWrites.length,
  }).then((outcome) => ({ outcome, results }));
}

beforeEach(() => {
  vi.clearAllMocks();
  rules.rows = [];
});

describe("writeBatchHours and the sync exclusions", () => {
  it("leaves the hours of a metric switched off out of the profile", async () => {
    rules.rows = [
      {
        user_id: "user-1",
        source: "APPLE_HEALTH",
        type: "ACTIVITY_STEPS",
        from_at: null,
        to_at: null,
      },
    ];
    const { outcome, results } = await run([
      hour(0, "ACTIVITY_STEPS", 9),
      hour(1, "ACTIVITY_STEPS", 10),
      hour(2, "FLIGHTS_CLIMBED", 9),
    ]);
    expect(results[0]).toEqual({
      index: 0,
      status: "skipped",
      reason: "excluded",
    });
    expect(results[1]).toMatchObject({ status: "skipped", reason: "excluded" });
    expect(results[2]).toMatchObject({ status: "inserted" });
    const written = vi.mocked(writeHourBuckets).mock.calls[0]![3];
    expect(written.map((w) => w.type)).toEqual(["FLIGHTS_CLIMBED"]);
    expect(outcome.hourInsertedCount).toBe(1);
  });

  it("leaves out only the hours a range covers", async () => {
    rules.rows = [
      {
        user_id: "user-1",
        source: "APPLE_HEALTH",
        type: "ACTIVITY_STEPS",
        from_at: new Date(Date.UTC(2026, 5, 11, 7)),
        to_at: new Date(Date.UTC(2026, 5, 11, 7, 59)),
      },
    ];
    const { results } = await run([
      hour(0, "ACTIVITY_STEPS", 9),
      hour(1, "ACTIVITY_STEPS", 10),
    ]);
    expect(results[0]).toMatchObject({ status: "skipped", reason: "excluded" });
    expect(results[1]).toMatchObject({ status: "inserted" });
  });

  it("writes nothing when every hour is kept out", async () => {
    rules.rows = [
      {
        user_id: "user-1",
        source: "APPLE_HEALTH",
        type: "ACTIVITY_STEPS",
        from_at: null,
        to_at: null,
      },
    ];
    await run([hour(0, "ACTIVITY_STEPS", 9)]);
    expect(writeHourBuckets).not.toHaveBeenCalled();
  });
});
