import { describe, expect, it } from "vitest";

import { trendHintFor } from "../trend-hint";

describe("trendHintFor", () => {
  it("hides at 0 readings (chart empty-state owns this)", () => {
    expect(trendHintFor(0)).toEqual({ kind: "hidden" });
  });

  it("shows the right remainder between 1 and 4", () => {
    expect(trendHintFor(1)).toEqual({ kind: "show", remaining: 4 });
    expect(trendHintFor(4)).toEqual({ kind: "show", remaining: 1 });
  });

  it("hides once 5 readings reached", () => {
    expect(trendHintFor(5)).toEqual({ kind: "hidden" });
    expect(trendHintFor(99)).toEqual({ kind: "hidden" });
  });
});
