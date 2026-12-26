/**
 * A wall-clock time the autumn change repeats means the first of its two
 * instants, in every zone and through every function that turns a clock time
 * into an instant. A time the spring change skips moves forward by the hour.
 *
 * The expected instants are written out from the zones' rules, never computed
 * by the code under test.
 */
import { describe, expect, it } from "vitest";

import {
  expandScheduleSlots,
  type ScheduleLike,
} from "@/lib/medications/scheduling/cadence";
import {
  occurrencesBetween,
  type CanonicalSchedule,
} from "@/lib/medications/scheduling/recurrence";
import { normaliseDateRange } from "@/lib/doctor-report-helpers";
import { shiftDateKey } from "@/lib/tz/format";
import {
  getUserTodayBounds,
  localHmAsUtc,
  startOfLocalDayKey,
} from "@/lib/tz/local-day";
import {
  secondPassOf,
  wallClockInTz,
  zonedWallClockToUtc,
} from "@/lib/tz/wall-clock";

interface Case {
  zone: string;
  day: string;
  time: string;
  expected: string;
}

/** Times that occur twice; `expected` is the first, an hour before the second. */
const DOUBLED: Case[] = [
  {
    zone: "Europe/Berlin",
    day: "2027-10-31",
    time: "02:30",
    expected: "2027-10-31T00:30:00.000Z",
  },
  {
    zone: "Europe/Berlin",
    day: "2027-10-31",
    time: "02:00",
    expected: "2027-10-31T00:00:00.000Z",
  },
  {
    zone: "Europe/London",
    day: "2027-10-31",
    time: "01:30",
    expected: "2027-10-31T00:30:00.000Z",
  },
  {
    zone: "Australia/Sydney",
    day: "2027-04-04",
    time: "02:30",
    expected: "2027-04-03T15:30:00.000Z",
  },
  {
    zone: "Pacific/Auckland",
    day: "2027-04-04",
    time: "02:30",
    expected: "2027-04-03T13:30:00.000Z",
  },
  {
    zone: "America/New_York",
    day: "2027-11-07",
    time: "01:30",
    expected: "2027-11-07T05:30:00.000Z",
  },
  // The hour before midnight repeats: 24:00 goes back to 23:00.
  {
    zone: "America/Santiago",
    day: "2027-04-03",
    time: "23:30",
    expected: "2027-04-04T02:30:00.000Z",
  },
  // Midnight itself repeats: 01:00 goes back to 00:00.
  {
    zone: "America/Havana",
    day: "2027-11-07",
    time: "00:00",
    expected: "2027-11-07T04:00:00.000Z",
  },
  {
    zone: "America/Havana",
    day: "2027-11-07",
    time: "00:30",
    expected: "2027-11-07T04:30:00.000Z",
  },
];

/** Times the spring change skips: read an hour later. */
const SKIPPED: Case[] = [
  {
    zone: "Europe/Berlin",
    day: "2027-03-28",
    time: "02:30",
    expected: "2027-03-28T01:30:00.000Z",
  },
  {
    zone: "Europe/London",
    day: "2027-03-28",
    time: "01:30",
    expected: "2027-03-28T01:30:00.000Z",
  },
  {
    zone: "Australia/Sydney",
    day: "2027-10-03",
    time: "02:30",
    expected: "2027-10-02T16:30:00.000Z",
  },
  {
    zone: "Pacific/Auckland",
    day: "2027-09-26",
    time: "02:30",
    expected: "2027-09-25T14:30:00.000Z",
  },
  {
    zone: "America/New_York",
    day: "2027-03-14",
    time: "02:30",
    expected: "2027-03-14T07:30:00.000Z",
  },
  {
    zone: "America/Santiago",
    day: "2027-09-05",
    time: "00:30",
    expected: "2027-09-05T04:30:00.000Z",
  },
  {
    zone: "America/Havana",
    day: "2027-03-14",
    time: "00:00",
    expected: "2027-03-14T05:00:00.000Z",
  },
];

const HOUR_MS = 3_600_000;

function wall({ day, time }: Case) {
  const [year, month, date] = day.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  return { year, month, day: date, hour, minute };
}

function daily(time: string): CanonicalSchedule {
  return {
    id: "daily",
    rrule: "FREQ=DAILY",
    rollingIntervalDays: null,
    timesOfDay: [time],
    daysOfWeek: null,
    windowStart: time,
    windowEnd: time,
    reminderGraceMinutes: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
  };
}

/** The engine's one slot on the case's day. */
function engineSlots(c: Case): string[] {
  const at = new Date(c.expected);
  return occurrencesBetween(
    daily(c.time),
    new Date(at.getTime() - 12 * HOUR_MS),
    new Date(at.getTime() + 12 * HOUR_MS),
    {
      medication: {
        id: "med",
        startsOn: new Date("2026-01-01T00:00:00.000Z"),
        endsOn: null,
        endedAt: null,
        oneShot: false,
        createdAt: new Date("2026-01-01T12:00:00.000Z"),
      },
      timeZone: c.zone,
      lastIntakeAt: null,
      rollingAnchor: "courseStart",
    },
  ).map((o) => o.at.toISOString());
}

describe.each([
  ["repeated", DOUBLED],
  ["skipped", SKIPPED],
])("a %s wall-clock time", (_kind, cases) => {
  it.each(cases)("$zone $day $time is $expected", (c) => {
    const w = wall(c);
    expect(zonedWallClockToUtc(w, c.zone).toISOString()).toBe(c.expected);
    expect(engineSlots(c)).toEqual([c.expected]);
    // Whatever moment of the day the caller stands at.
    const dayStart = startOfLocalDayKey(c.day, c.zone).getTime();
    const dayEnd = startOfLocalDayKey(shiftDateKey(c.day, 1), c.zone).getTime();
    for (let at = dayStart; at < dayEnd; at += HOUR_MS / 2) {
      expect(
        localHmAsUtc(new Date(at), c.zone, w.hour, w.minute).toISOString(),
      ).toBe(c.expected);
    }
  });
});

describe("the cases above are what they claim", () => {
  it.each(DOUBLED)("$zone $day $time reads twice", (c) => {
    const first = new Date(c.expected);
    const { year, month, day, hour, minute } = wall(c);
    for (const at of [first, new Date(first.getTime() + HOUR_MS)]) {
      expect(wallClockInTz(at, c.zone)).toMatchObject({
        year,
        month,
        day,
        hour,
        minute,
      });
    }
    expect(
      wallClockInTz(new Date(first.getTime() - HOUR_MS), c.zone).hour,
    ).not.toBe(hour);
  });
});

describe("the day a repeated midnight starts", () => {
  it("begins at the first of the two in America/Havana, and lasts 25 hours", () => {
    const zone = "America/Havana";
    const noon = new Date("2027-11-07T17:00:00.000Z");
    const { start, end } = getUserTodayBounds(noon, zone);
    expect(start.toISOString()).toBe("2027-11-07T04:00:00.000Z");
    expect(end.toISOString()).toBe("2027-11-08T04:59:59.999Z");
    expect(localHmAsUtc(noon, zone, 0, 0)).toEqual(start);
  });
});

describe("secondPassOf", () => {
  it("names the second reading of a repeated time, and only of the first", () => {
    const first = new Date("2027-10-31T00:30:00.000Z");
    const second = new Date("2027-10-31T01:30:00.000Z");
    expect(secondPassOf(first, "Europe/Berlin")).toEqual(second);
    expect(secondPassOf(second, "Europe/Berlin")).toBeNull();
    for (const at of [
      "2027-10-30T23:59:00.000Z",
      "2027-10-31T02:00:00.000Z",
      "2027-03-28T01:30:00.000Z",
      "2027-07-01T10:00:00.000Z",
    ]) {
      expect(secondPassOf(new Date(at), "Europe/Berlin")).toBeNull();
    }
    // Lord Howe Island goes back by half an hour.
    expect(
      secondPassOf(new Date("2027-04-03T14:45:00.000Z"), "Australia/Lord_Howe"),
    ).toEqual(new Date("2027-04-03T15:15:00.000Z"));
  });
});

describe("a report clamped to its longest range", () => {
  // The last hour of the day before the range repeats: it starts after both.
  it.each([
    ["Africa/Cairo", "2028-10-28T21:59:59.999Z", "2026-10-29T22:00:00.000Z"],
    [
      "America/Santiago",
      "2028-04-04T03:59:59.999Z",
      "2026-04-05T04:00:00.000Z",
    ],
  ])("%s", (tz, endDate, start) => {
    const range = normaliseDateRange(
      { startDate: "2020-01-01T00:00:00.000Z", endDate },
      new Date(endDate),
      tz,
    );
    expect(range.start.toISOString()).toBe(start);
  });
});

it("the plan walked without a medication context means the first too", () => {
  const schedule = {
    windowStart: "02:30",
    windowEnd: "02:30",
    daysOfWeek: null,
  } as ScheduleLike;
  const from = new Date("2027-10-30T12:00:00.000Z");
  const to = new Date("2027-10-31T12:00:00.000Z");
  const slots = expandScheduleSlots(
    schedule,
    0,
    from,
    to,
    from,
    "Europe/Berlin",
  );
  // The walk starts at the first day's midnight, so that day's slot leads.
  expect(slots.map((s) => s.windowStart.toISOString())).toEqual([
    "2027-10-30T00:30:00.000Z",
    "2027-10-31T00:30:00.000Z",
  ]);
});
