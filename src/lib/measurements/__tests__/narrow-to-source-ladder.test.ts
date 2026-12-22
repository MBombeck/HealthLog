import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { narrowToSourceLadder } from "../newest-per-type";

const PRIORITY = { metricPriority: { weight: ["WITHINGS", "APPLE_HEALTH"] } };
const at = (iso: string) => new Date(iso);

describe("narrowToSourceLadder", () => {
  it("keeps each day's ladder-winning source of a ranked type, in input order", () => {
    const rows = [
      {
        type: "WEIGHT",
        value: 80,
        measuredAt: at("2026-07-01T06:00:00Z"),
        source: "WITHINGS" as const,
      },
      {
        type: "WEIGHT",
        value: 83,
        measuredAt: at("2026-07-01T09:00:00Z"),
        source: "APPLE_HEALTH" as const,
      },
      {
        type: "BLOOD_GLUCOSE",
        value: 95,
        measuredAt: at("2026-07-01T07:00:00Z"),
        source: "APPLE_HEALTH" as const,
      },
      {
        type: "WEIGHT",
        value: 82,
        measuredAt: at("2026-07-02T09:00:00Z"),
        source: "APPLE_HEALTH" as const,
      },
    ];
    const kept = narrowToSourceLadder(rows, PRIORITY, "UTC");
    // Day one: the second scale's reading drops; day two has only it.
    // Glucose carries no ladder and passes untouched.
    expect(kept.map((r) => r.value)).toEqual([80, 95, 82]);
  });

  it("cuts days in the person's zone", () => {
    // 23:30 UTC is the next morning in Berlin, a day of its own there.
    const rows = [
      {
        type: "WEIGHT",
        value: 80,
        measuredAt: at("2026-07-01T06:00:00Z"),
        source: "WITHINGS" as const,
      },
      {
        type: "WEIGHT",
        value: 83,
        measuredAt: at("2026-07-01T23:30:00Z"),
        source: "APPLE_HEALTH" as const,
      },
    ];
    expect(
      narrowToSourceLadder(rows, PRIORITY, "UTC").map((r) => r.value),
    ).toEqual([80]);
    expect(
      narrowToSourceLadder(rows, PRIORITY, "Europe/Berlin").map((r) => r.value),
    ).toEqual([80, 83]);
  });

  it("passes sleep stage rows untouched", () => {
    const rows = [
      {
        type: "SLEEP_DURATION",
        value: 60,
        measuredAt: at("2026-07-01T01:00:00Z"),
        source: "WITHINGS" as const,
      },
      {
        type: "SLEEP_DURATION",
        value: 70,
        measuredAt: at("2026-07-01T01:00:00Z"),
        source: "APPLE_HEALTH" as const,
      },
    ];
    expect(narrowToSourceLadder(rows, PRIORITY, "UTC")).toHaveLength(2);
  });
});
