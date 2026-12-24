import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

/**
 * The day's sleep total (main night plus naps) is read only where the day is
 * meant and named. Every other sleep surface shows the night
 * (`SleepNight.asleepMinutes`, `nightSleepMinutes`), so a nap is never added
 * to a night silently. A new reader of the day total names itself here with
 * its reason; `analytics/__tests__/sleep-night-or-day.test.ts` holds what
 * each surface shows.
 */
const READERS: Record<string, string> = {
  "lib/analytics/sleep-night.ts": "defines the day total beside the night",
  "lib/insights/derived/sleep-score.ts":
    "carries the day total beside the night for the sleep debt",
  "lib/insights/derived/readiness-factors.ts":
    "the readiness sleep-debt part weighs the day's sleep, naps included, as the sleep page's debt does",
  "lib/insights/derived/sleep-rhythm.ts":
    "the sleep debt weighs the day's sleep, naps included, against the need",
  "lib/ai/coach/snapshot-blocks/sleep-block.ts":
    "names the day total apart from the night (dayTotalWithNapsMinutes)",
};

describe("readers of the day's sleep total", () => {
  it("are the named ones", () => {
    const files = readSourceFolder("src", {
      floor: 3000,
      include: (rel) =>
        !rel.includes("__tests__") && !rel.includes("generated"),
    });
    const readers = files
      .filter(([, text]) => /\b(dayAsleepMinutes|daySleepMinutes)\b/.test(text))
      .map(([rel]) => rel)
      .sort();
    expect(readers.length).toBeGreaterThan(3);
    expect(readers).toEqual(Object.keys(READERS).sort());
  });
});
