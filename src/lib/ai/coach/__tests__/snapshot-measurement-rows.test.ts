/**
 * The Coach's measurement read hands a cumulative type out as one canonical
 * day total per local day (`day-series.ts`), so the daily and weekly blocks
 * that average their rows read steps per day, not a mean chunk, and two
 * sources of one day are never averaged or added.
 */
import { describe, expect, it, vi } from "vitest";

const rows = vi.hoisted(() => ({ value: [] as unknown[] }));
vi.mock("@/lib/measurements/newest-per-type", () => ({
  readNewestRowsPerType: vi.fn(async () => ({
    rows: rows.value,
    cappedTypes: [],
  })),
}));

import { readSnapshotMeasurementRows } from "../snapshot-prelude";

const base = {
  deviceType: null,
  ingestTokenId: null,
  externalId: null,
  sleepStage: null,
  glucoseContext: null,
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
      "UTC",
      { steps: ["APPLE_HEALTH", "GARMIN"] },
    );
    const steps = out.filter((r) => r.type === "ACTIVITY_STEPS");
    expect(steps).toHaveLength(1);
    expect(steps[0]!.value).toBe(8000);
    expect(steps[0]!.measuredAt.toISOString()).toBe("2026-06-01T20:00:00.000Z");
    expect(out.filter((r) => r.type === "WEIGHT").map((r) => r.value)).toEqual([
      80,
    ]);
  });
});
