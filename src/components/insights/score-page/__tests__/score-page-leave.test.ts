import { describe, expect, it } from "vitest";

import { leavesScorePage } from "../score-page-leave";

/**
 * When a score page sends the reader back to Insights. Only a score that
 * has no value anywhere has no page; a day the reader picked, or a window
 * whose 30 days hold nothing while older values exist, shows its empty day.
 */
const empty = { days: [], score: null };
const scored = { days: [{ day: "2026-12-10", value: 70 }], score: 70 };

describe("leavesScorePage", () => {
  it("leaves when nothing was picked, the window is empty and presence knows no value", () => {
    expect(leavesScorePage({ day: null, detail: empty, known: false })).toBe(
      true,
    );
  });

  it("leaves when the score serves no detail at all", () => {
    expect(leavesScorePage({ day: null, detail: null, known: false })).toBe(
      true,
    );
  });

  it("stays on a day the reader picked, even an empty one", () => {
    expect(
      leavesScorePage({ day: "2026-11-20", detail: empty, known: false }),
    ).toBe(false);
  });

  it("stays when the last value is older than the window", () => {
    expect(leavesScorePage({ day: null, detail: empty, known: true })).toBe(
      false,
    );
  });

  it("stays while presence has not answered or failed", () => {
    expect(
      leavesScorePage({ day: null, detail: empty, known: undefined }),
    ).toBe(false);
  });

  it("stays when the window holds a value", () => {
    expect(leavesScorePage({ day: null, detail: scored, known: false })).toBe(
      false,
    );
  });
});
