import { describe, expect, it } from "vitest";

import { priorPeriodByPoint } from "../comparison-shift";

/** A month row as the server's month tier sends it: the 1st, at noon UTC. */
const month = (y: number, m: number, v: number) => ({
  timestamp: Date.UTC(y, m - 1, 1, 12),
  values: { v },
});

describe("priorPeriodByPoint() on days", () => {
  const noon = (day: string) => Date.parse(`${day}T12:00:00.000Z`);

  it.each([
    // The day of a clock change in either direction, and a leap day.
    ["2024-03-31", "lastMonth", "2024-04-30"],
    ["2024-10-27", "lastMonth", "2024-11-26"],
    ["2024-02-29", "lastYear", "2025-02-28"],
    ["2024-03-01", "lastYear", "2025-03-01"],
  ] as const)("lays %s (%s) under %s", (day, shift, under) => {
    const prior = priorPeriodByPoint(
      [{ timestamp: noon(day), values: { v: 7 } }],
      shift,
      "day",
      1,
    );
    expect([...prior]).toEqual([[noon(under), { v: 7 }]]);
  });
});

describe("priorPeriodByPoint() on weeks", () => {
  // Saturday 6 to Friday 12 January 2024, shifted by 365 days to Sunday 5 to
  // Saturday 11 January 2025: one Sunday week, two Monday weeks.
  const days = Array.from({ length: 7 }, (_, i) => ({
    timestamp: Date.UTC(2024, 0, 6 + i, 12),
    values: { v: i + 1 },
  }));

  it("folds the shifted days into the account's own weeks", () => {
    const at = (weekStart: 1 | 7) => [
      ...priorPeriodByPoint(days, "lastYear", "week", weekStart),
    ];
    expect(at(7)).toEqual([[Date.UTC(2025, 0, 5), { v: 4 }]]);
    expect(at(1)).toEqual([
      [Date.UTC(2024, 11, 30), { v: 1 }],
      [Date.UTC(2025, 0, 6), { v: 4.5 }],
    ]);
  });
});

describe("priorPeriodByPoint() on months", () => {
  const rows = Array.from({ length: 36 }, (_, i) => month(2023, 1 + i, i));

  // 365 days after 1 March 2023 is 29 February 2024: pushed by days, every
  // month before a leap day landed one month short of its own.
  it("puts last year's month under the same month, across a leap year", () => {
    const prior = priorPeriodByPoint(rows, "lastYear", "month", 1);
    for (let i = 12; i < 36; i += 1) {
      expect(prior.get(Date.UTC(2023, i, 1))?.v, `month ${i}`).toBe(i - 12);
    }
  });

  // 30 days after 1 January is 31 January: a month was compared with itself.
  it("puts the month before under each month", () => {
    const prior = priorPeriodByPoint(rows, "lastMonth", "month", 1);
    for (let i = 1; i < 36; i += 1) {
      expect(prior.get(Date.UTC(2023, i, 1))?.v, `month ${i}`).toBe(i - 1);
    }
  });
});
