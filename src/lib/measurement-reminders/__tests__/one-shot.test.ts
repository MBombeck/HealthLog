import { describe, expect, it } from "vitest";

import {
  isOneShot,
  oneShotDueAt,
  rescheduledDueAt,
  type ReminderScheduleInput,
} from "@/lib/measurement-reminders/scheduling";

const TZ = "Europe/Berlin";
const base: ReminderScheduleInput = {
  intervalDays: null,
  rrule: null,
  anchorDate: new Date("2026-12-29T23:00:00.000Z"), // 30 December in Berlin
  notifyHour: 9,
  lastSatisfiedAt: null,
  createdAt: new Date("2026-12-01T10:00:00.000Z"),
  endsOn: null,
};
const DUE = new Date("2026-12-30T08:00:00.000Z");

describe("a one-time reminder", () => {
  it("is due on its day at the notify hour, also once that hour has passed", () => {
    expect(isOneShot(base)).toBe(true);
    expect(oneShotDueAt(base, TZ)).toEqual(DUE);
    expect(
      rescheduledDueAt(base, TZ, new Date("2027-03-01T00:00:00.000Z")),
    ).toEqual(DUE);
  });

  it("is due no more once it was done, and has no date without a day", () => {
    const done = { ...base, lastSatisfiedAt: DUE };
    expect(oneShotDueAt(done, TZ)).toBeNull();
    expect(oneShotDueAt({ ...base, anchorDate: null }, TZ)).toBeNull();
  });

  it("leaves a recurring one to its rhythm, past the last time it was done", () => {
    const yearly = {
      ...base,
      intervalDays: 365,
      lastSatisfiedAt: new Date("2027-01-05T10:00:00.000Z"),
    };
    expect(isOneShot(yearly)).toBe(false);
    const next = rescheduledDueAt(yearly, TZ, DUE);
    expect(next!.getTime()).toBeGreaterThan(yearly.lastSatisfiedAt.getTime());
  });
});
