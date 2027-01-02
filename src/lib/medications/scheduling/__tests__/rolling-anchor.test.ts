import { describe, expect, it } from "vitest";

import { rollingAnchorPastSkips } from "../rolling-anchor";
import { computeNextDueAt } from "../next-due";
import type { WorkerScheduleRow } from "../worker-helpers";

const TZ = "Europe/Berlin";
const weekly = (over: Partial<WorkerScheduleRow> = {}): WorkerScheduleRow => ({
  id: "s1",
  windowStart: "09:00",
  windowEnd: "09:00",
  daysOfWeek: null,
  timesOfDay: ["09:00"],
  reminderGraceMinutes: null,
  rrule: null,
  rollingIntervalDays: 7,
  scheduleType: "SCHEDULED",
  cyclicOnWeeks: null,
  cyclicOffWeeks: null,
  ...over,
});
const medication = (
  schedules: WorkerScheduleRow[] = [weekly()],
  endsOn: Date | null = null,
) => ({
  id: "m1",
  startsOn: null,
  endsOn,
  endedAt: null,
  oneShot: false,
  createdAt: new Date("2026-01-01T08:00:00Z"),
  schedules,
});
const TAKEN = new Date("2026-03-04T16:00:00Z"); // next: 11 March, then 18, 25

function next(
  skips: Array<[at: string, decided?: string]>,
  med = medication(),
): string | null {
  const lastIntakeAt = rollingAnchorPastSkips({
    medication: med,
    userTz: TZ,
    lastIntakeAt: TAKEN,
    skips: skips.map(([at, decided]) => ({
      scheduledFor: new Date(at),
      updatedAt: new Date(decided ?? at),
    })),
  });
  return (
    computeNextDueAt({
      medication: med,
      schedules: med.schedules,
      now: new Date("2026-03-18T12:00:00Z"),
      userTz: TZ,
      lastIntakeAt,
    })?.toISOString() ?? null
  );
}

describe("a skip on a plan counted from the last dose", () => {
  it("leaves the open dose due while nothing was skipped", () => {
    expect(next([])).toBe("2026-03-11T08:00:00.000Z");
  });

  it("answers last week's dose and leaves today's due", () => {
    expect(next([["2026-03-18T10:58:00Z"]])).toBe("2026-03-18T08:00:00.000Z");
  });

  it("does the same when the skip stands on the slot it answers", () => {
    expect(next([["2026-03-11T08:00:00Z", "2026-03-18T10:58:00Z"]])).toBe(
      "2026-03-18T08:00:00.000Z",
    );
  });

  it("counts a second one the same day once today's dose is due", () => {
    // 08:35 answers last week's, 09:20 the dose of 09:00.
    expect(next([["2026-03-18T07:35:00Z"], ["2026-03-18T08:20:00Z"]])).toBe(
      "2026-03-25T08:00:00.000Z",
    );
  });

  it.each([
    ["before today's dose is due", "2026-03-18T07:35:00Z", "07:50"],
    ["after it", "2026-03-18T08:20:00Z", "08:40"],
  ])("reads the same one from a second phone once, %s", (_, first, again) => {
    expect(next([[first], [`2026-03-18T${again}:00Z`]])).toBe(
      "2026-03-18T08:00:00.000Z",
    );
  });

  it("moves on by one more interval when today's is skipped too", () => {
    expect(
      next([
        ["2026-03-11T08:00:00Z", "2026-03-18T10:58:00Z"],
        ["2026-03-18T08:00:00Z", "2026-03-18T11:05:00Z"],
      ]),
    ).toBe("2026-03-25T08:00:00.000Z");
  });

  it("keeps the weekday when the dose is skipped on its day or the day before", () => {
    expect(next([["2026-03-11T19:00:00Z"]])).toBe("2026-03-18T08:00:00.000Z");
    expect(next([["2026-03-10T19:00:00Z"]])).toBe("2026-03-18T08:00:00.000Z");
  });

  it("passes every week that went by unanswered, not one per tap", () => {
    expect(next([["2026-03-27T10:00:00Z"]])).toBe("2026-04-01T07:00:00.000Z");
  });

  it("ignores a skip long before the open dose", () => {
    expect(next([["2026-03-06T10:00:00Z"]])).toBe("2026-03-11T08:00:00.000Z");
  });

  it("finds no dose when the course ends first", () => {
    expect(
      next(
        [["2026-03-11T08:00:00Z"]],
        medication([weekly()], new Date("2026-03-15T00:00:00Z")),
      ),
    ).toBeNull();
  });

  it("leaves two plans counted from the last dose alone", () => {
    const med = medication([
      weekly(),
      weekly({ id: "s2", rollingIntervalDays: 10 }),
    ]);
    expect(next([["2026-03-18T10:58:00Z"]], med)).toBe(
      "2026-03-11T08:00:00.000Z",
    );
  });
});
