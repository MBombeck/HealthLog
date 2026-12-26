/** Which weekday may be called the best and the worst (`mood-patterns.ts`). */
import { describe, expect, it } from "vitest";

import { weekdayExtremes } from "../mood-patterns";

const week = (cells: Array<[avg: number | null, count: number]>) =>
  Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    avgScore: cells[weekday]?.[0] ?? null,
    count: cells[weekday]?.[1] ?? 0,
  }));

describe("weekdayExtremes", () => {
  it("names no day from one logged weekday", () => {
    expect(weekdayExtremes(week([[4, 9]]))).toBeNull();
  });

  it("leaves out a weekday with fewer than three logged days", () => {
    expect(
      weekdayExtremes(
        week([
          [4, 3],
          [1, 2],
          [3, 5],
        ]),
      ),
    ).toEqual({ best: 0, worst: 2 });
  });

  it("names no day when all of them read the same", () => {
    expect(
      weekdayExtremes(
        week([
          [3, 4],
          [3, 4],
        ]),
      ),
    ).toBeNull();
  });
});
