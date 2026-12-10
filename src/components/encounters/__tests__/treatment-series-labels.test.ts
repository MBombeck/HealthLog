import { describe, expect, it } from "vitest";

import { TREATMENT_SERIES_STATUSES } from "@/lib/treatment-series/derive";

import {
  SERIES_STATUS_TONE,
  seriesStatusText,
} from "../treatment-series-labels";

const t = (key: string) => key;

/**
 * A series that is over is a finished item, not a warning: whether it ended
 * because the person ended it, because every session took place, or because
 * its last valid day passed, it reads as completed in the neutral tone of
 * every other finished item (an ended medication, a past visit).
 */
describe("treatment series status words", () => {
  it("reads a series past its last valid day as completed", () => {
    expect(seriesStatusText(t, "EXPIRED")).toBe(
      "treatmentSeries.status.completed",
    );
    expect(seriesStatusText(t, "COMPLETED")).toBe(
      "treatmentSeries.status.completed",
    );
  });

  it("gives a finished series the neutral tone", () => {
    expect(SERIES_STATUS_TONE.EXPIRED).toBe("neutral");
    expect(SERIES_STATUS_TONE.COMPLETED).toBe("neutral");
  });

  it("never warns about a series", () => {
    for (const status of TREATMENT_SERIES_STATUSES) {
      expect(["warning", "destructive"]).not.toContain(
        SERIES_STATUS_TONE[status],
      );
    }
  });
});
