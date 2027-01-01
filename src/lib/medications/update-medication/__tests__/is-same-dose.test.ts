/** The first date of a changed plan, left out or asked for, by the calendar. */
import { describe, expect, it } from "vitest";

import { isSameDose } from "../moved-doses";

const userTz = "Europe/Berlin";
/** In Berlin; the clocks go forward on 28 March 2027. */
const date = (day: string, clock: string, offset: string) =>
  new Date(`${day}T${clock}:00${offset}`);

describe("the first date of a changed plan", () => {
  const to = date("2027-03-31", "08:00", "+02:00");
  const next = date("2027-04-14", "08:00", "+02:00");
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
    expect(isSameDose({ at, to, next, userTz })).toBe(same);
  });

  it("weekly: three days are the same dose, four are not", () => {
    const week = date("2027-04-07", "08:00", "+02:00");
    const on = (at: Date) => isSameDose({ at, to, next: week, userTz });
    expect(on(date("2027-03-28", "21:00", "+02:00"))).toBe(true);
    expect(on(date("2027-03-27", "23:00", "+01:00"))).toBe(false);
  });
});
