import { describe, expect, it } from "vitest";

import { moodScaleColor } from "../scale-color";

describe("moodScaleColor", () => {
  it.each([
    [1, "var(--scale-low)"],
    [1.99, "var(--scale-low)"],
    [2, "var(--scale-mid-low)"],
    [2.99, "var(--scale-mid-low)"],
    [3, "var(--scale-mid)"],
    [3.49, "var(--scale-mid)"],
    [3.5, "var(--scale-good)"],
    [5, "var(--scale-good)"],
  ])("places %s on its step", (score, color) => {
    expect(moodScaleColor(score)).toBe(color);
  });
});
