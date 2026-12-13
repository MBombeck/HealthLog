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

describe("readCachedDenseIntradayFoldEstimate", () => {
  it("counts once an hour, and reads in between share the answer", async () => {
    const { readCachedDenseIntradayFoldEstimate, FOLD_ESTIMATE_TTL_MS } =
      await import("@/lib/admin/dense-intraday-fold-estimate");
    let counts = 0;
    const client = async () => {
      counts++;
      return null;
    };
    const t0 = 1_000_000;
    await readCachedDenseIntradayFoldEstimate(client, t0);
    await readCachedDenseIntradayFoldEstimate(client, t0 + 1_000);
    await readCachedDenseIntradayFoldEstimate(
      client,
      t0 + FOLD_ESTIMATE_TTL_MS - 1,
    );
    expect(counts).toBe(1);
    await readCachedDenseIntradayFoldEstimate(
      client,
      t0 + FOLD_ESTIMATE_TTL_MS,
    );
    expect(counts).toBe(2);
  });
});
