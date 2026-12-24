import { describe, expect, it } from "vitest";

import { correctedRevisionPayload } from "../revision-correction";
import { editableTimesMax } from "../revision-times";

const row = { scheduleType: "SCHEDULED", rollingIntervalDays: null };

describe("editableTimesMax", () => {
  it("offers the times where one row can take them", () => {
    expect(editableTimesMax(undefined)).toBe(8);
    expect(editableTimesMax([])).toBe(8);
    expect(editableTimesMax([row])).toBe(8);
    expect(editableTimesMax([{ ...row, rollingIntervalDays: 7 }])).toBe(1);
  });

  it("holds a one-time medication to one time", () => {
    expect(editableTimesMax([row], { oneShot: true })).toBe(1);
    expect(editableTimesMax([row], { oneShot: false })).toBe(8);
  });

  it("leaves the times of several rows and of an as-needed plan alone", () => {
    expect(editableTimesMax([row, row])).toBe(0);
    expect(editableTimesMax([{ ...row, scheduleType: "PRN" }])).toBe(0);
    expect(
      editableTimesMax([{ ...row, scheduleType: "PRN" }], { oneShot: true }),
    ).toBe(0);
  });

  it("is what the server refuses by, so the dialog never offers a refusal", () => {
    const archived = {
      timesOfDay: ["08:00"],
      windowStart: "08:00",
      windowEnd: "08:00",
      scheduleType: "SCHEDULED",
      rrule: null,
      rollingIntervalDays: null,
      daysOfWeek: null,
    };
    const times = ["09:00", "10:00", "11:00"];
    for (const oneShot of [false, true])
      for (const payload of [
        [archived],
        [archived, archived],
        [{ ...archived, rollingIntervalDays: 7 }],
        [{ ...archived, scheduleType: "PRN", timesOfDay: [] }],
      ]) {
        const max = editableTimesMax(payload, { oneShot });
        for (const n of [1, 2, 3])
          expect(
            correctedRevisionPayload(payload, times.slice(0, n), {
              oneShot,
            }) !== null,
            JSON.stringify({ oneShot, n, max }),
          ).toBe(n <= max);
      }
  });
});
