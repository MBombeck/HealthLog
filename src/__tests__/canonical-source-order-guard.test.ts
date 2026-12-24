import { describe, expect, it } from "vitest";

import { readSourceFolder } from "./helpers/source-files";

/**
 * Which source a day is read from is one order (`canonicalSourceOrderSql`):
 * the ladder, the name, and behind both a source whose summed day is 0. A
 * reader that writes `ORDER BY (rank), source` itself brings back the day on
 * which a phone's 0 hides the steps of the watch, on its own surface only, so
 * two pages disagree about one day.
 *
 * The files below pick a source for types that are never summed.
 */
const NOT_SUMMED: Record<string, string> = {
  "lib/analytics/resting-pulse-read.ts": "resting pulse",
  "lib/jobs/pulse-day-mean.ts": "pulse",
  "lib/measurements/dense-series-read.ts":
    "pulse, glucose, heart rate variability, blood oxygen",
  "lib/measurements/series/read-blood-pressure.ts": "blood pressure",
};

const HAND_WRITTEN_ORDER =
  /\(\$\{[^}]*rank[^}]*\}\)\s*,\s*(?:\$\{\w+\}\.|\w+\.)?"?source"?::text/i;

const files = readSourceFolder("src", {
  floor: 1000,
  include: (rel) =>
    !rel.startsWith("generated/") &&
    !rel.includes("__tests__/") &&
    /\.tsx?$/.test(rel),
});

describe("the order a day's source is picked in", () => {
  it("is written once, and by hand only for types that are never summed", () => {
    const byHand = files
      .filter(
        ([rel, src]) =>
          rel !== "lib/analytics/source-rank-sql.ts" &&
          HAND_WRITTEN_ORDER.test(src),
      )
      .map(([rel]) => rel)
      .sort();
    expect(byHand).toEqual(Object.keys(NOT_SUMMED).sort());
  });

  it("is asked by every reader that folds summed types", () => {
    const asking = files.filter(([, src]) =>
      /\bcanonicalSourceOrderSql\s*\(/.test(src),
    );
    expect(asking.length).toBeGreaterThanOrEqual(10);
  });
});
