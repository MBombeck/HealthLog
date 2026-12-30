import { describe, expect, it } from "vitest";

import {
  correctedRevisionPayload,
  dailyRevisionEntry,
} from "@/lib/medications/scheduling/revision-correction";

const WEEKLY = {
  timesOfDay: ["08:00"],
  windowStart: "08:00",
  windowEnd: "10:00",
  daysOfWeek: "3",
  rrule: "FREQ=WEEKLY;BYDAY=WE",
  rollingIntervalDays: null,
  scheduleType: "SCHEDULED",
  cyclicOnWeeks: null,
  cyclicOffWeeks: null,
  doseWindows: [{ timeOfDay: "08:00", start: "07:00", end: "09:00" }],
  label: "Morning",
  dose: "5 mg",
  reminderGraceMinutes: 45,
};
const ROLLING = { ...WEEKLY, rrule: null, rollingIntervalDays: 7 };
const PRN = { ...WEEKLY, rrule: null, scheduleType: "PRN", timesOfDay: [] };

describe("correctedRevisionPayload", () => {
  it("changes no row when only the period is corrected", () => {
    const rows = [WEEKLY, ROLLING];
    expect(correctedRevisionPayload(rows, undefined)).toEqual(rows);
    expect(correctedRevisionPayload(rows, ["08:00"])).toEqual(rows);
    expect(correctedRevisionPayload([PRN], undefined)).toEqual([PRN]);
    expect(correctedRevisionPayload([], undefined)).toEqual([]);
  });

  it("moves the times of a single row and keeps everything else about it", () => {
    expect(correctedRevisionPayload([WEEKLY], ["08:00", "20:00"])).toEqual([
      { ...WEEKLY, timesOfDay: ["08:00", "20:00"], windowEnd: "20:00" },
    ]);
    // A window of a time that is gone goes with it.
    expect(correctedRevisionPayload([WEEKLY], ["09:00"])).toEqual([
      {
        ...WEEKLY,
        timesOfDay: ["09:00"],
        windowStart: "09:00",
        windowEnd: "09:00",
        doseWindows: null,
      },
    ]);
  });

  it("refuses times it could not place", () => {
    expect(correctedRevisionPayload([WEEKLY, ROLLING], ["09:00"])).toBeNull();
    expect(correctedRevisionPayload([PRN], ["09:00"])).toBeNull();
    expect(correctedRevisionPayload([ROLLING], ["09:00", "20:00"])).toBeNull();
    expect(
      correctedRevisionPayload([WEEKLY], ["09:00", "20:00"], { oneShot: true }),
    ).toBeNull();
    expect(correctedRevisionPayload([ROLLING], ["09:00"])).toMatchObject([
      { rollingIntervalDays: 7, timesOfDay: ["09:00"] },
    ]);
  });

  it("stores a daily row where the phase had none", () => {
    expect(correctedRevisionPayload([], ["07:00", "19:00"])).toEqual([
      dailyRevisionEntry(["07:00", "19:00"]),
    ]);
  });
});
