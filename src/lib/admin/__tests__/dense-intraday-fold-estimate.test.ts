import { describe, expect, it } from "vitest";

import { buildFoldEstimate } from "@/lib/admin/dense-intraday-fold-estimate";

describe("buildFoldEstimate", () => {
  it("groups by year, newest first, and prices each year", () => {
    const estimate = buildFoldEstimate(
      [
        { type: "PULSE", year: 2025, rows: BigInt(1000) },
        { type: "OXYGEN_SATURATION", year: 2025, rows: 50 },
        { type: "PULSE", year: 2026, rows: BigInt(400) },
      ],
      200,
    );
    expect(estimate).toEqual({
      bytesPerRow: 200,
      years: [
        { year: 2026, counts: { PULSE: 400 }, bytes: 80_000 },
        {
          year: 2025,
          counts: { PULSE: 1000, OXYGEN_SATURATION: 50 },
          bytes: 210_000,
        },
      ],
    });
  });

  it("gives counts without bytes before Postgres has a row estimate", () => {
    expect(
      buildFoldEstimate([{ type: "PULSE", year: 2026, rows: 3 }], null).years,
    ).toEqual([{ year: 2026, counts: { PULSE: 3 }, bytes: null }]);
  });

  it("is empty for a host without dense rows", () => {
    expect(buildFoldEstimate([], 120)).toEqual({ years: [], bytesPerRow: 120 });
  });
});
