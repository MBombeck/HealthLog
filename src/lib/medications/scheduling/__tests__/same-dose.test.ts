/** The first date of a changed plan, left out or asked for, by the calendar. */
import { describe, expect, it } from "vitest";

import {
  isSameDose,
  rhythmThatDecides,
} from "@/lib/medications/scheduling/same-dose";

const userTz = "Europe/Berlin";
/** In Berlin; the clocks go forward on 28 March 2027. */
const date = (day: string, clock: string, offset: string) =>
  new Date(`${day}T${clock}:00${offset}`);

describe("the first date of a changed plan", () => {
  const to = date("2027-03-31", "08:00", "+02:00");
  it.each([
    // Half of two weeks, before and after the minute, over the clock change.
    [date("2027-03-24", "07:58", "+01:00"), false],
    [date("2027-03-24", "08:02", "+01:00"), false],
    [date("2027-03-24", "23:59", "+01:00"), false],
    // A day early and a day late.
    [date("2027-03-23", "08:00", "+01:00"), false],
    [date("2027-03-25", "00:01", "+01:00"), true],
    [date("2027-03-25", "08:00", "+01:00"), true],
  ])("every two weeks, taken %s", (at, same) => {
    expect(isSameDose({ at, to, rhythm: 14, userTz })).toBe(same);
  });

  it("weekly: three days are the same dose, four are not", () => {
    const on = (at: Date) => isSameDose({ at, to, rhythm: 7, userTz });
    expect(on(date("2027-03-28", "21:00", "+02:00"))).toBe(true);
    expect(on(date("2027-03-27", "23:00", "+01:00"))).toBe(false);
  });

  it.each([
    // Both once a week or more rarely: the new rhythm.
    [7, true, 7, 7],
    [7, false, 14, 14],
    [14, true, 7, 7],
    [28, true, 7, 7],
    [7, true, 400, 400],
    // Counted every three to six days: the old one.
    [3, true, 7, 3],
    [5, true, 7, 5],
    [6, true, 14, 6],
    // More often, or several fixed days a week: every date is asked for.
    [2, true, 7, 0],
    [1, true, 7, 0],
    [1, false, 7, 0],
    [3, false, 7, 0],
    // The new plan more often than once a week.
    [7, true, 1, 0],
    [14, false, 2, 0],
  ])(
    "%s days (counted: %s) to %s: %s decides",
    (days, isCounted, to, rhythm) => {
      expect(rhythmThatDecides({ days, isCounted }, to)).toBe(rhythm);
    },
  );
});
