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

  it("drops a capped type's oldest day, which the cap cut, before the pick", () => {
    const w = (
      iso: string,
      value: number,
      source: "WITHINGS" | "APPLE_HEALTH",
    ) => ({
      type: "WEIGHT",
      value,
      measuredAt: at(iso),
      source,
    });
    // The cap kept only the second scale's late reading of July 1st.
    const rows = [
      w("2026-07-01T20:00:00Z", 83, "APPLE_HEALTH"),
      w("2026-07-02T06:00:00Z", 80, "WITHINGS"),
      w("2026-07-02T09:00:00Z", 82, "APPLE_HEALTH"),
    ];
    const capped = new Set(["WEIGHT"]);
    expect(
      narrowToSourceLadder(rows, PRIORITY, "UTC", capped).map((r) => r.value),
    ).toEqual([80]);
    // Uncapped, July 1st is whole and its one source stands.
    expect(
      narrowToSourceLadder(rows, PRIORITY, "UTC").map((r) => r.value),
    ).toEqual([83, 80]);
    // A capped read of a single day keeps that day.
    expect(
      narrowToSourceLadder(rows.slice(1), PRIORITY, "UTC", capped).map(
        (r) => r.value,
      ),
    ).toEqual([80]);
  });

  it("keeps every device of the winning source for a point value, one for a daily total", () => {
    const row = (
      type: string,
      value: number,
      hour: number,
      deviceType: string,
    ) => ({
      type,
      value,
      measuredAt: at(`2026-07-01T0${hour}:00:00Z`),
      source: "APPLE_HEALTH" as const,
      deviceType,
    });
    // The tile ranks a day by source alone, so the later reading stands.
    expect(
      narrowToSourceLadder(
        [row("WEIGHT", 81.4, 6, "scale"), row("WEIGHT", 82.9, 9, "unknown")],
        PRIORITY,
        "UTC",
      ).map((r) => r.value),
    ).toEqual([81.4, 82.9]);
    // Two devices' pieces of one day's steps would add up.
    expect(
      narrowToSourceLadder(
        [
          row("ACTIVITY_STEPS", 5000, 6, "watch"),
          row("ACTIVITY_STEPS", 4000, 9, "phone"),
        ],
        PRIORITY,
        "UTC",
      ).map((r) => r.value),
    ).toEqual([5000]);
  });
});
