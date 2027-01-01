import { expect, it } from "vitest";

import {
  toRevisionPayloadEntry,
  type ScheduleRevisionEntry,
} from "@/lib/medications/scheduling/schedule-eras";
import { carryLines } from "@/lib/medications/update-medication/carry-lines";

type Cadence = Partial<ScheduleRevisionEntry>;

const entry = (cadence: Cadence): ScheduleRevisionEntry =>
  toRevisionPayloadEntry({
    timesOfDay: ["08:00"],
    windowStart: "08:00",
    windowEnd: "08:00",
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
    ...cadence,
  });
const row = (id: string, cadence: Cadence, lineId: string | null = null) => ({
  ...entry(cadence),
  id,
  lineId,
});

const daily = (...timesOfDay: string[]): Cadence => ({ timesOfDay });
const weekly = (day: string, ...timesOfDay: string[]): Cadence => ({
  timesOfDay,
  rrule: `FREQ=WEEKLY;BYDAY=${day}`,
});
const asNeeded: Cadence = { timesOfDay: [], scheduleType: "PRN" };

it.each<[string, ReturnType<typeof row>[], Cadence[], (string | null)[]]>([
  ["the same plan", [row("a", daily("08:00"))], [daily("08:00")], ["a"]],
  ["another time", [row("a", daily("08:00"))], [daily("20:00")], ["a"]],
  [
    "another rhythm",
    [row("a", daily("08:00"))],
    [weekly("MO", "08:00")],
    ["a"],
  ],
  [
    "a line edited before",
    [row("b", daily("08:00"), "a")],
    [daily("09:00")],
    ["a"],
  ],
  [
    "two lines in another order",
    [row("a", daily("08:00")), row("b", weekly("MO", "09:00"))],
    [weekly("MO", "09:00"), daily("08:00")],
    ["b", "a"],
  ],
  [
    "a line added",
    [row("a", daily("08:00"))],
    [daily("08:00"), weekly("MO", "09:00")],
    ["a", null],
  ],
  [
    "the only line taken as needed",
    [row("a", daily("08:00")), row("p", asNeeded)],
    [asNeeded, daily("08:00")],
    ["p", "a"],
  ],
  [
    "two lines taken as needed",
    [row("p", asNeeded), row("q", asNeeded)],
    [asNeeded, asNeeded],
    [null, null],
  ],
  ["a first plan", [], [daily("08:00")], [null]],
])("carries %s", (_name, before, after, lines) => {
  expect(carryLines(before, after.map(entry))).toEqual(lines);
});

it("gives an old line to one new row at most", () => {
  const lines = carryLines(
    [row("a", daily("08:00", "20:00"))],
    [daily("08:00"), daily("20:00")].map(entry),
  );
  expect(lines.filter((line) => line === "a")).toHaveLength(1);
});
