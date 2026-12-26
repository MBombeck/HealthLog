import { describe, expect, it } from "vitest";

import { canonicalSchedulesFromRevision } from "@/lib/medications/scheduling/schedule-eras";
import {
  occurrencesBetween,
  type RecurrenceContext,
} from "@/lib/medications/scheduling/recurrence";
import { summariseRevisionEntries } from "@/lib/medications/scheduling/revision-entries";

/** One archived row as the write path snapshots it, a daily plan by default. */
function archived(overrides: Record<string, unknown> = {}) {
  return {
    timesOfDay: ["08:00"],
    windowStart: "08:00",
    windowEnd: "09:00",
    daysOfWeek: null,
    rrule: null,
    rollingIntervalDays: null,
    scheduleType: "SCHEDULED",
    cyclicOnWeeks: null,
    cyclicOffWeeks: null,
    doseWindows: null,
    label: null,
    dose: null,
    reminderGraceMinutes: null,
    ...overrides,
  };
}

const DAILY = {
  rrule: null,
  rollingIntervalDays: null,
  daysOfWeek: null,
  cyclicOnWeeks: null,
  cyclicOffWeeks: null,
  rhythmUnreadable: false,
};

const only = (overrides: Record<string, unknown>) =>
  summariseRevisionEntries([archived(overrides)])[0];

describe("summariseRevisionEntries", () => {
  it.each([
    ["a calendar rule", { rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=WE" }],
    ["a rolling interval", { rollingIntervalDays: 7 }],
    ["weekdays", { daysOfWeek: "1,3,5" }],
    ["weekdays every second week", { daysOfWeek: "i2;1,3,5" }],
    ["every second week, any day", { daysOfWeek: "i2;" }],
    [
      "weeks on and off",
      { scheduleType: "CYCLIC", cyclicOnWeeks: 3, cyclicOffWeeks: 1 },
    ],
    [
      "weeks on with none off",
      { scheduleType: "CYCLIC", cyclicOnWeeks: 3, cyclicOffWeeks: 0 },
    ],
    ["an as-needed plan", { scheduleType: "PRN", timesOfDay: [] }],
    // Read by the engine, though no form writes them.
    ["a rule with a week start", { rrule: "FREQ=WEEKLY;BYDAY=MO;WKST=SU" }],
    ["the first Monday of a month", { rrule: "FREQ=MONTHLY;BYDAY=1MO" }],
    ["a long interval", { rollingIntervalDays: 400 }],
  ])("carries %s as it is archived", (_name, rhythm) => {
    expect(only(rhythm)).toEqual({
      timesOfDay: ["08:00"],
      label: null,
      dose: null,
      scheduleType: "SCHEDULED",
      ...DAILY,
      ...rhythm,
    });
  });

  it("keeps each row's own rhythm", () => {
    const entries = summariseRevisionEntries([
      archived({ rrule: "FREQ=WEEKLY;BYDAY=MO" }),
      archived({ rollingIntervalDays: 3 }),
    ]);
    expect(entries.map((e) => [e.rrule, e.rollingIntervalDays])).toEqual([
      ["FREQ=WEEKLY;BYDAY=MO", null],
      [null, 3],
    ]);
  });

  it.each([
    ["a rule that is no rule", { rrule: "every other day" }],
    ["a rule without a frequency", { rrule: "BYDAY=MO" }],
    ["an empty rule", { rrule: "" }],
    ["a rule of another type", { rrule: 5 }],
    ["an interval as text", { rollingIntervalDays: "7" }],
    ["an interval of nothing", { rollingIntervalDays: 0 }],
    ["half a day", { rollingIntervalDays: 2.5 }],
    ["weekdays in words", { daysOfWeek: "monday" }],
    ["weekdays partly in words", { daysOfWeek: "1,wed" }],
    ["weekdays of another type", { daysOfWeek: [1, 3] }],
    ["a cycle without its weeks", { scheduleType: "CYCLIC" }],
    [
      "a cycle of no weeks",
      { scheduleType: "CYCLIC", cyclicOnWeeks: 0, cyclicOffWeeks: 1 },
    ],
    [
      "a cycle without its weeks off",
      { scheduleType: "CYCLIC", cyclicOnWeeks: 3 },
    ],
    ["a type nobody knows", { scheduleType: "LUNAR" }],
  ])("flags %s instead of letting it read as every day", (_name, damaged) => {
    expect(only(damaged).rhythmUnreadable).toBe(true);
  });

  it("does not flag a damaged field the reading order passes over", () => {
    expect(
      only({ rrule: "FREQ=WEEKLY;BYDAY=MO", daysOfWeek: "monday" }),
    ).toMatchObject({ rrule: "FREQ=WEEKLY;BYDAY=MO", rhythmUnreadable: false });
  });

  it("flags every rule the dose engine expands to nothing", () => {
    const ctx: RecurrenceContext = {
      medication: {
        id: "med-1",
        startsOn: new Date("2026-06-01T00:00:00Z"),
        endsOn: null,
        oneShot: false,
        createdAt: new Date("2026-06-01T00:00:00Z"),
      },
      lastIntakeAt: null,
      timeZone: "Europe/Berlin",
    };
    for (const rrule of [
      "FREQ=DAILY",
      "FREQ=WEEKLY;BYDAY=MO;WKST=SU",
      "FREQ=MONTHLY;BYDAY=1MO",
      "every other day",
      "FREQ=SOMETIMES",
      "",
    ]) {
      const payload = [archived({ rrule })];
      const [schedule] = canonicalSchedulesFromRevision({ id: "r", payload });
      const doses = occurrencesBetween(
        schedule,
        new Date("2026-06-01T00:00:00Z"),
        new Date("2026-09-01T00:00:00Z"),
        ctx,
      );
      expect(
        summariseRevisionEntries(payload)[0].rhythmUnreadable,
        `"${rrule}" gives ${doses.length} doses`,
      ).toBe(doses.length === 0);
    }
  });

  it("gives an old row without times its window start, as the engine does", () => {
    const old = { timesOfDay: undefined, windowStart: "07:30" };
    expect(only(old).timesOfDay).toEqual(["07:30"]);
    expect(only({ ...old, daysOfWeek: "3" }).timesOfDay).toEqual(["07:30"]);
    expect(only({ ...old, scheduleType: "PRN" }).timesOfDay).toEqual([]);
    expect(only({ ...old, rrule: "FREQ=WEEKLY;BYDAY=WE" }).timesOfDay).toEqual([
      "07:30",
    ]);
  });

  it("never throws on a damaged payload", () => {
    expect(summariseRevisionEntries([null])[0].rhythmUnreadable).toBe(true);
    expect(summariseRevisionEntries({ not: "an array" })).toEqual([]);
  });

  it("gives week counts for a cyclic row only", () => {
    expect(only({ cyclicOnWeeks: 3, cyclicOffWeeks: 1 })).toMatchObject(DAILY);
  });
});
