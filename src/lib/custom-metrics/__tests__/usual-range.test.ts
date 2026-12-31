import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import { usualRange } from "../day-values";

const days = (values: readonly number[]) =>
  values.map((value, i) => ({
    value,
    measuredAt: new Date(Date.UTC(2026, 10, 1 + i, 12)),
  })) as unknown as Parameters<typeof usualRange>[0];

describe("the usual range of an own metric", () => {
  it("spans the days before", () => {
    const range = usualRange(days([4, 5, 6, 5, 4, 6, 5, 7]), "Europe/Berlin")!;
    expect(range.lo).toBeLessThan(5);
    expect(range.hi).toBeGreaterThan(5);
    expect(range.n).toBe(8);
  });

  it("is none where most days read the same number", () => {
    for (const usual of [0, 5]) {
      const mostly = [usual, usual, usual, 9, usual, usual, usual, usual];
      expect(usualRange(days(mostly), "Europe/Berlin")).toBeNull();
    }
  });
});
