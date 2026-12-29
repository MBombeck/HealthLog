import { describe, expect, it } from "vitest";

import {
  occurrencesBetween,
  type CanonicalSchedule,
} from "@/lib/medications/scheduling/recurrence";

function slots(zone: string, times: string[], from: string, to: string) {
  const schedule: CanonicalSchedule = {
    id: "s",
    windowStart: times[0]!,
    windowEnd: times[0]!,
    timesOfDay: times,
    daysOfWeek: null,
    rrule: null,
    rollingIntervalDays: null,
    reminderGraceMinutes: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
  };
  return occurrencesBetween(schedule, new Date(from), new Date(to), {
    timeZone: zone,
    lastIntakeAt: null,
    medication: {
      id: "m",
      startsOn: null,
      endsOn: null,
      oneShot: false,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    },
  } as Parameters<typeof occurrencesBetween>[3]).map((o) => [
    o.at.toISOString(),
    o.timeOfDay,
  ]);
}

describe("two times on one moment when the clocks go forward", () => {
  it.each([
    ["Europe/Berlin", ["02:30", "03:30"], "2027-03-28T01:30:00.000Z", "03:30"],
    ["Europe/Berlin", ["03:15", "02:15"], "2027-03-28T01:15:00.000Z", "03:15"],
    ["America/Havana", ["00:30", "01:30"], "2027-03-14T05:30:00.000Z", "01:30"],
  ])("%s %j is one slot", (zone, times, at, label) => {
    const around = Date.parse(at);
    const from = new Date(around - 3 * 3_600_000).toISOString();
    const to = new Date(around + 3 * 3_600_000).toISOString();
    expect(slots(zone, times, from, to)).toEqual([[at, label]]);
  });

  it("leaves neighbouring times and every other day alone", () => {
    expect(
      slots(
        "Europe/Berlin",
        ["02:30", "03:30", "03:31"],
        "2027-03-27T23:00:00.000Z",
        "2027-03-29T10:00:00.000Z",
      ),
    ).toEqual([
      ["2027-03-28T01:30:00.000Z", "03:30"],
      ["2027-03-28T01:31:00.000Z", "03:31"],
      ["2027-03-29T00:30:00.000Z", "02:30"],
      ["2027-03-29T01:30:00.000Z", "03:30"],
      ["2027-03-29T01:31:00.000Z", "03:31"],
    ]);
  });
});
