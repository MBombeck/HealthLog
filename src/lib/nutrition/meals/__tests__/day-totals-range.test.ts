/**
 * The Health Connect day-total write refuses what is not a plausible amount:
 * NaN (which fails a plain `> max` test), the infinities a unit factor
 * overflows to, and negatives, the same floor the meal write holds.
 */
import { describe, expect, it, vi } from "vitest";

const { writeNutrientDayTotals } = vi.hoisted(() => ({
  writeNutrientDayTotals: vi.fn(
    async (_u: string, _s: string, entries: Array<{ index: number }>) => ({
      statuses: entries.map((e) => ({ index: e.index, status: "inserted" })),
    }),
  ),
}));
vi.mock("@/lib/nutrients/day-total-write", () => ({
  writeNutrientDayTotals,
  confirmTotals: vi.fn(),
}));

import type { PrismaClient } from "@/generated/prisma/client";

import { writeHealthConnectDayTotals } from "../day-totals";

const db = {
  nutrientIntakeDay: {
    findMany: vi.fn(async () => []),
    deleteMany: vi.fn(async () => ({ count: 0 })),
  },
} as unknown as PrismaClient;

describe("writeHealthConnectDayTotals", () => {
  it.each([
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    1.7976931348623157e308,
    -1.8e306,
    -5,
  ])("refuses %d as out of range and writes nothing", async (amount) => {
    writeNutrientDayTotals.mockClear();
    const outcomes = await writeHealthConnectDayTotals(
      db,
      "user-1",
      [{ day: "2026-12-01", code: "water", amount, origin: null }],
      { zeroRemoves: true },
    );
    expect(outcomes).toEqual([{ status: "skipped", reason: "out_of_range" }]);
    expect(writeNutrientDayTotals.mock.calls[0]?.[2]).toEqual([]);
  });

  it("writes a plausible amount", async () => {
    const outcomes = await writeHealthConnectDayTotals(db, "user-1", [
      { day: "2026-12-01", code: "water", amount: 1500.0004, origin: null },
    ]);
    expect(outcomes).toEqual([{ status: "inserted" }]);
  });
});
