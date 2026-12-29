import { describe, expect, it } from "vitest";

import { withMissingNights } from "../missing-nights";

const noon = (day: string) => Date.parse(`${day}T12:00:00Z`);
const point = (day: string, type: string, value: number) => ({
  date: day,
  timestamp: noon(day),
  [type]: value,
});
const label = (at: Date) => at.toISOString().slice(0, 10);

describe("withMissingNights", () => {
  it("puts an empty point on every night between two that is not there", () => {
    const filled = withMissingNights(
      [
        point("2026-12-18", "PAP_USAGE", 400),
        point("2026-12-19", "PAP_USAGE", 410),
        point("2026-12-22", "PAP_USAGE", 420),
      ],
      ["PAP_USAGE"],
      label,
    );
    expect(filled).toEqual([
      point("2026-12-18", "PAP_USAGE", 400),
      point("2026-12-19", "PAP_USAGE", 410),
      { date: "2026-12-20", timestamp: noon("2026-12-20") },
      { date: "2026-12-21", timestamp: noon("2026-12-21") },
      point("2026-12-22", "PAP_USAGE", 420),
    ]);
  });

  it("leaves every other series as it is", () => {
    const points = [
      point("2026-12-18", "WEIGHT", 80),
      point("2026-12-22", "WEIGHT", 81),
    ];
    expect(withMissingNights(points, ["WEIGHT"], label)).toEqual(points);
  });
});
