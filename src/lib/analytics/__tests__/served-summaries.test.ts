import { describe, expect, it } from "vitest";

import { withReadingsOnly } from "../served-summaries";

describe("withReadingsOnly", () => {
  it("keeps the types with a reading and drops the empty ones", () => {
    const summaries = {
      WEIGHT: { count: 2, latest: 80 },
      PULSE: { count: 0, latest: null },
      SLEEP_DURATION: { count: 1, latest: 420 },
    };
    expect(withReadingsOnly(summaries)).toEqual({
      WEIGHT: { count: 2, latest: 80 },
      SLEEP_DURATION: { count: 1, latest: 420 },
    });
    // The seeded object the server keeps reading is left as it was.
    expect(summaries.PULSE).toEqual({ count: 0, latest: null });
  });
});
