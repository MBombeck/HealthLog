/**
 * The dose counted from the last one that nobody answered, on a medication
 * added with a last take from before: a dose from before the plan's start is
 * not asked for, one after it is.
 */
import { expect, it } from "vitest";
import { userDayKey } from "@/lib/tz/format";
import { buildExpectedLedger } from "../expected-ledger";

const schedule = (days: number, time: string) => ({
  id: "r",
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
  daysOfWeek: null,
  reminderGraceMinutes: null,
  rrule: null,
  rollingIntervalDays: days,
  scheduleType: "SCHEDULED" as const,
  cyclicOnWeeks: null,
  cyclicOffWeeks: null,
  doseWindows: null,
});

/** The open doses on 26 March, the last take at 06:30 on `taken`. */
function openDoses(
  days: number,
  taken: number,
  startsOn: string | null,
  time = "06:30",
) {
  const at = new Date(Date.UTC(2026, 2, taken, 5, 30));
  const now = new Date("2026-03-26T11:00:00Z");
  return buildExpectedLedger({
    medicationId: "m",
    plan: {
      oneShot: false,
      createdAt: new Date("2026-02-24T06:00:00Z"),
      startsOn: startsOn ? new Date(`${startsOn}T00:00:00Z`) : null,
      endsOn: null,
      endedAt: null,
      timeZone: "Europe/Berlin",
      lastIntakeAt: at,
    },
    schedules: [schedule(days, time)],
    from: now,
    to: now,
    now,
    intakeInstants: [at],
    intakes: [],
  })
    .stillOpenRollingBands()
    .map((band) => userDayKey(band.at, "Europe/Berlin"));
}

it.each([
  [1, 22, "2026-03-26", ["2026-03-26"]],
  [2, 20, "2026-03-26", []],
  [7, 5, "2026-03-26", []],
  // Forgotten for real: the plan ran when the dose came due.
  [7, 5, "2026-03-05", ["2026-03-12"]],
  [7, 5, "2026-03-01", ["2026-03-12"]],
  [7, 5, "2026-03-12", ["2026-03-12"]],
  [7, 5, "2026-03-13", ["2026-03-13"]],
  [1, 22, null, ["2026-03-23"]],
  // Added ahead of its start: nothing is owed before that day.
  [7, 5, "2026-04-02", []],
  [1, 22, "2026-04-02", []],
])(
  "every %i days, last taken on %i March, from %s on",
  (days, taken, start, open) => {
    expect(openDoses(days, taken, start)).toEqual(open);
  },
);

it("keeps a dose just after midnight on the start day, still the day before in UTC", () => {
  expect(openDoses(7, 5, "2026-03-12", "00:30")).toEqual(["2026-03-12"]);
});

it("keeps the forgotten dose of the start day itself", () => {
  expect(openDoses(7, 1, "2026-03-10")).toEqual(["2026-03-10"]);
});
