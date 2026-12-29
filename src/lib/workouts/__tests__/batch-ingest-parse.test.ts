import { describe, expect, it } from "vitest";

import { parseWorkoutBatch } from "@/lib/workouts/batch-ingest-parse";
import {
  INVALID_PART_REASONS,
  omittedAnswer,
} from "@/lib/workouts/omit-invalid-parts";

function entry(overrides: Record<string, unknown> = {}) {
  return {
    sportType: "running",
    startedAt: "2026-05-14T06:30:00.000Z",
    endedAt: "2026-05-14T07:15:00.000Z",
    source: "APPLE_HEALTH",
    externalId: "hk-uuid-1",
    ...overrides,
  };
}

describe("parseWorkoutBatch", () => {
  it("parses a clean batch and leaves nothing out", () => {
    const result = parseWorkoutBatch({
      workouts: [
        entry({ samples: [{ t: "2026-05-14T06:30:00.000Z", hr: 120 }] }),
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.omittedParts.size).toBe(0);
    expect(result.data.workouts[0]?.samples).toHaveLength(1);
  });

  it("leaves out only the samples arrays that are malformed", () => {
    const result = parseWorkoutBatch({
      workouts: [
        entry({ externalId: "hk-a", samples: [{ t: "nope", hr: 4000 }] }),
        entry({ externalId: "hk-b" }),
        entry({ externalId: "hk-c", samples: [] }),
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...result.omittedParts]).toEqual([
      [0, ["samples"]],
      [2, ["samples"]],
    ]);
    // Every entry keeps its full typed shape.
    expect(result.data.workouts).toHaveLength(3);
    expect(result.data.workouts[1]?.externalId).toBe("hk-b");
    expect(result.data.workouts[0]?.samples).toBeUndefined();
  });

  it("drops malformed zones alone and keeps their workout", () => {
    const zones = [1, 2, 3].map((zone) => ({ zone, seconds: 60 }));
    const result = parseWorkoutBatch({
      workouts: [
        entry({ heartRateZones: { source: "user", zones: [] }, stepCount: 9 }),
        entry({ heartRateZones: { source: "user", zones } }),
        entry({ samples: [], heartRateZones: { source: "nobody", zones } }),
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...result.omittedParts]).toEqual([
      [0, ["heartRateZones"]],
      [2, ["samples", "heartRateZones"]],
    ]);
    expect(result.data.workouts[0]).toMatchObject({ stepCount: 9 });
    expect(result.data.workouts[0]?.heartRateZones).toBeUndefined();
    expect(result.data.workouts[1]?.heartRateZones?.zones).toEqual(zones);
  });

  it("keeps failing the whole batch when any other field is wrong", () => {
    const result = parseWorkoutBatch({
      workouts: [
        entry({ endedAt: "2026-05-14T06:00:00.000Z" }),
        entry({ externalId: "hk-b", samples: [{ t: "nope" }] }),
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toMatch(/endedAt/i);
  });

  it("fails the batch when the envelope itself is not a batch", () => {
    expect(parseWorkoutBatch({ workouts: [] }).ok).toBe(false);
    expect(parseWorkoutBatch(null).ok).toBe(false);
    expect(parseWorkoutBatch({ workouts: "nope" }).ok).toBe(false);
  });

  it("leaves out a track, also one whose fault shows only without the series", () => {
    const coordinates = [
      [7.21, 51.48],
      [7.22, 51.49],
    ];
    const route = { geometry: { type: "LineString", coordinates } };
    const short = {
      ...route,
      sampleTimestamps: [{ t: "2026-05-14T06:30:00.000Z" }],
    };
    const result = parseWorkoutBatch({
      workouts: [
        entry({ route: { geometry: { type: "Point" } }, stepCount: 9 }),
        entry({ samples: [], route: short }),
        entry({ samples: [], route }),
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect([...result.omittedParts]).toEqual([
      [0, ["route"]],
      [1, ["samples", "route"]],
      [2, ["samples"]],
    ]);
    expect(result.data.workouts[0]).toMatchObject({ stepCount: 9 });
    expect(result.data.workouts[1]?.route).toBeUndefined();
    expect(result.data.workouts[2]?.route?.geometry.coordinates).toHaveLength(
      2,
    );
  });

  it("names the reason codes the answer carries", () => {
    expect(INVALID_PART_REASONS).toEqual({
      samples: "invalid_samples",
      route: "invalid_route",
      totals: "invalid_totals",
      heartRateZones: "invalid_heart_rate_zones",
    });
    expect(omittedAnswer(undefined)).toEqual({});
    expect(omittedAnswer([])).toEqual({});
    expect(omittedAnswer(["samples", "route"])).toEqual({
      reason: "invalid_samples",
      omitted: ["samples", "route"],
    });
  });
});
