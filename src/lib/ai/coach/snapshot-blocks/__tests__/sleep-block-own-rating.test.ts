/**
 * The person's own night rating reaches the Coach beside the measured
 * night, labelled as felt: on each night it rated (`ownRating`) and as a
 * summary (7 and 30 nights, and per level the measured time asleep).
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/logging/context", () => ({ annotate: vi.fn() }));

import { buildSleepTimelineBlock, summariseOwnRatings } from "../sleep-block";

const TZ = "Europe/Berlin";

function night(wake: string, minutes: number) {
  return {
    value: minutes,
    measuredAt: new Date(`${wake}T05:00:00.000Z`),
    sleepStage: null,
    source: "APPLE_HEALTH" as const,
    ingestTokenId: null,
  };
}

describe("own sleep rating in the Coach sleep block", () => {
  it("puts the rating on its night and a labelled summary beside the timeline", () => {
    const snapshot: Record<string, unknown> = {};
    buildSleepTimelineBlock({
      sleepRows: [
        night("2026-12-10", 420),
        night("2026-12-11", 360),
        night("2026-12-12", 480),
      ],
      ratingRows: [
        { value: 4, externalId: "sleep-rating:2026-12-10", source: "MANUAL" },
        { value: 2, externalId: "sleep-rating:2026-12-11", source: "MANUAL" },
        { value: 4, externalId: "sleep-rating:2026-12-12", source: "MANUAL" },
        // Not a rating row: ignored.
        { value: 5, externalId: "uuid-1", source: "MANUAL" },
        // A rating id on another source is no rating of the person's.
        {
          value: 1,
          externalId: "sleep-rating:2026-12-09",
          source: "APPLE_HEALTH",
        },
      ],
      now: new Date("2026-12-12T09:00:00.000Z"),
      sourcePriorityJson: null,
      userTz: TZ,
      weekStart: 1,
      recentCutoff: new Date("2026-12-01T00:00:00.000Z"),
      snapshot,
      metrics: new Set(),
      counts: {},
      registerBlock: () => {},
      groundingValues: new Map(),
    });
    const sleep = snapshot.sleep as {
      timeline: { recent: Array<{ date: string; ownRating?: number }> };
      ownRating: {
        scale: string;
        last7: { nights: number; mean: number };
        byLevel: Array<{
          rating: number;
          nights: number;
          meanMeasuredAsleepMinutes: number | null;
        }>;
      };
    };
    expect(sleep.timeline.recent.map((n) => [n.date, n.ownRating])).toEqual([
      ["2026-12-10", 4],
      ["2026-12-11", 2],
      ["2026-12-12", 4],
    ]);
    expect(sleep.ownRating.scale).toMatch(/Felt, not measured/);
    expect(sleep.ownRating.last7).toEqual({ nights: 3, mean: 3.3 });
    expect(sleep.ownRating.byLevel).toEqual([
      { rating: 4, nights: 2, meanMeasuredAsleepMinutes: 450 },
      { rating: 2, nights: 1, meanMeasuredAsleepMinutes: 360 },
    ]);
  });

  it("summarises the ratings even when no measured night is in the window", () => {
    const snapshot: Record<string, unknown> = {};
    buildSleepTimelineBlock({
      sleepRows: [],
      ratingRows: [
        { value: 3, externalId: "sleep-rating:2026-12-11", source: "MANUAL" },
      ],
      now: new Date("2026-12-12T09:00:00.000Z"),
      sourcePriorityJson: null,
      userTz: TZ,
      weekStart: 1,
      recentCutoff: new Date("2026-12-01T00:00:00.000Z"),
      snapshot,
      metrics: new Set(),
      counts: {},
      registerBlock: () => {},
      groundingValues: new Map(),
    });
    expect(
      (snapshot.sleep as { ownRating?: { last7: unknown } }).ownRating?.last7,
    ).toEqual({ nights: 1, mean: 3 });
  });

  it("adds nothing when no night is rated", () => {
    expect(summariseOwnRatings(new Map(), new Map(), "2026-12-12")).toBeNull();
  });

  it("counts a window by wake day", () => {
    const ratings = new Map([
      ["2026-12-12", 5],
      ["2026-12-05", 1],
    ]);
    const s = summariseOwnRatings(ratings, new Map(), "2026-12-12") as {
      last7: { nights: number };
      last30: { nights: number; mean: number };
    };
    expect(s.last7.nights).toBe(1);
    expect(s.last30).toEqual({ nights: 2, mean: 3 });
  });
});
