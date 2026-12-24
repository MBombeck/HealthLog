/**
 * The Coach's measurement read hands a cumulative type out as one canonical
 * day total per local day (`day-series.ts`), so the daily and weekly blocks
 * that average their rows read steps per day, not a mean chunk, and two
 * sources of one day are never averaged or added.
 */
import { describe, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => ({
  value: [] as NewestPerTypeRow[],
  capped: [] as string[],
}));
// The read narrows each day to the ladder's source, as the real one does; only
// its statement is replaced by the fixture rows.
vi.mock("@/lib/measurements/newest-per-type", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/measurements/newest-per-type")>();
  return {
    ...actual,
    readNewestRowsPerType: vi.fn(
      async (
        _userId: string,
        _types: unknown,
        { ladder }: { ladder: SourceLadder },
      ) => ({
        rows: actual.narrowToSourceLadder(
          rows.value,
          ladder.priorityJson,
          ladder.timeZone,
          new Set(rows.capped),
        ),
        cappedTypes: rows.capped,
      }),
    ),
  };
});

import type {
  NewestPerTypeRow,
  SourceLadder,
} from "@/lib/measurements/newest-per-type";
import { readSnapshotMeasurementRows } from "../snapshot-prelude";

const base = {
  deviceType: null,
  ingestTokenId: null,
  externalId: null,
  sleepStage: null,
  glucoseContext: null,
  timeZone: null,
};

describe("readSnapshotMeasurementRows", () => {
  it("gives steps as one canonical day total and keeps other types as read", async () => {
    rows.value = [
      // Two chunks from the phone and the watch's own total the same day.
      {
        ...base,
        type: "ACTIVITY_STEPS",
        value: 3000,
        source: "APPLE_HEALTH",
        measuredAt: new Date("2026-06-01T08:00:00Z"),
      },
      {
        ...base,
        type: "ACTIVITY_STEPS",
        value: 5000,
        source: "APPLE_HEALTH",
        measuredAt: new Date("2026-06-01T18:00:00Z"),
      },
      {
        ...base,
        type: "ACTIVITY_STEPS",
        value: 9000,
        source: "GARMIN",
        measuredAt: new Date("2026-06-01T20:00:00Z"),
      },
      {
        ...base,
        type: "WEIGHT",
        value: 80,
        source: "MANUAL",
        measuredAt: new Date("2026-06-01T07:00:00Z"),
      },
    ];
    const out = await readSnapshotMeasurementRows(
      "u1",
      ["ACTIVITY_STEPS", "WEIGHT"],
      new Date("2026-05-01T00:00:00Z"),
      {
        priorityJson: {
          metricPriority: { steps: ["APPLE_HEALTH", "GARMIN"] },
        },
        timeZone: "UTC",
      },
    );
    const steps = out.filter((r) => r.type === "ACTIVITY_STEPS");
    expect(steps).toHaveLength(1);
    expect(steps[0]!.value).toBe(8000);
    expect(steps[0]!.measuredAt.toISOString()).toBe("2026-06-01T18:00:00.000Z");
    expect(out.filter((r) => r.type === "WEIGHT").map((r) => r.value)).toEqual([
      80,
    ]);
  });

  it("leaves out the oldest day of a type the row cap cut", async () => {
    // Newest first up to the cap: the first day kept only its evening.
    const step = (at: string, value: number): NewestPerTypeRow => ({
      ...base,
      type: "ACTIVITY_STEPS",
      value,
      source: "APPLE_HEALTH",
      measuredAt: new Date(at),
    });
    rows.value = [
      step("2026-06-01T21:00:00Z", 400),
      step("2026-06-02T08:00:00Z", 3000),
      step("2026-06-02T18:00:00Z", 5000),
    ];
    rows.capped = ["ACTIVITY_STEPS"];
    const out = await readSnapshotMeasurementRows(
      "u1",
      ["ACTIVITY_STEPS"],
      new Date("2026-05-01T00:00:00Z"),
      { priorityJson: null, timeZone: "UTC" },
    );
    expect(out.map((r) => [r.measuredAt.toISOString(), r.value])).toEqual([
      ["2026-06-02T18:00:00.000Z", 8000],
    ]);
    // Without the cap the same first day is whole and stays.
    rows.capped = [];
    const whole = await readSnapshotMeasurementRows(
      "u1",
      ["ACTIVITY_STEPS"],
      new Date("2026-05-01T00:00:00Z"),
      { priorityJson: null, timeZone: "UTC" },
    );
    expect(whole.map((r) => r.value)).toEqual([400, 8000]);
  });
});
