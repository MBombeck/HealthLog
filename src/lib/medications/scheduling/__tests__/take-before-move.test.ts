/**
 * Whose dose an entry from before a move answers. Who stays in one time zone
 * never gets that far: no intake is read. Through the routes and the reminder
 * check: `take-after-a-move.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const { auditRows, readIntakes, loadPlans } = vi.hoisted(() => ({
  auditRows: vi.fn(),
  readIntakes: vi.fn(),
  loadPlans: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    auditLog: { findMany: auditRows },
    medicationIntakeEvent: { findMany: readIntakes },
  },
}));
vi.mock("@/lib/medications/scheduling/slot-upsert", () => ({
  loadAttributeMedication: loadPlans,
}));

import { zonedWallClockToUtc } from "@/lib/tz/wall-clock";
import { takeBeforeMove } from "../take-before-move";

/** 8 July 2026, a Wednesday. */
const local = (zone: string, time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return zonedWallClockToUtc(
    { year: 2026, month: 7, day: 8, hour: hour!, minute: minute! },
    zone,
  );
};
const eight = (zone: string) => local(zone, "08:00");
const plan = (timesOfDay: string[], over: object = {}) => ({
  id: timesOfDay.join(),
  rrule: null,
  rollingIntervalDays: null,
  timesOfDay,
  daysOfWeek: null,
  windowStart: timesOfDay[0]!,
  windowEnd: timesOfDay[0]!,
  reminderGraceMinutes: null,
  scheduleType: "SCHEDULED",
  cyclicOnWeeks: null,
  cyclicOffWeeks: null,
  doseWindows: null,
  ...over,
});
const plans = (startsOn: string, ...schedules: object[]) =>
  loadPlans.mockResolvedValue({
    medication: {
      id: "m",
      startsOn: new Date(`${startsOn}T00:00:00Z`),
      endsOn: null,
      endedAt: null,
      oneShot: false,
      createdAt: new Date(`${startsOn}T00:00:00Z`),
      schedules,
    },
    lastIntakeAt: null,
  });
const moved = (previous: string | null, next: string) =>
  auditRows.mockResolvedValue([
    {
      createdAt: local(previous ?? next, "23:59"),
      details: JSON.stringify({ previous, next }),
    },
  ]);
const row = (zone: string, over: object = {}) => ({
  id: "row",
  scheduledFor: eight(zone),
  takenAt: eight(zone),
  createdAt: eight(zone),
  skipped: false,
  autoMissed: false,
  autoRecorded: false,
  attributionSource: "AUTO",
  ...over,
});
const asked = (zone: string, orSkipped = false, time = "08:00") =>
  takeBeforeMove({
    userId: "u",
    medicationId: "m",
    slot: local(zone, time),
    orSkipped,
  });

beforeEach(() => {
  readIntakes.mockReset().mockResolvedValue([]);
  loadPlans.mockReset();
  plans("2026-01-05", plan(["08:00"]));
});

it.each([
  ["no change of the zone", []],
  [
    "the same zone saved again",
    ['{"previous":"Europe/Berlin","next":"Europe/Berlin"}'],
  ],
  ["a first zone", ['{"previous":null,"next":"Europe/Berlin"}']],
  ["an entry nobody can read", ["{", null]],
])("reads no intake after %s", async (_, details) => {
  auditRows.mockResolvedValue(
    details.map((text) => ({ createdAt: new Date(), details: text })),
  );
  expect(await asked("Europe/Berlin")).toBeNull();
  expect(readIntakes).not.toHaveBeenCalled();
});

const [BERLIN, ATHENS, LONDON, NEW_YORK, ANGELES, AUCKLAND, HONOLULU, TOKYO] = [
  "Europe/Berlin",
  "Europe/Athens",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
  "Pacific/Auckland",
  "Pacific/Honolulu",
  "Asia/Tokyo",
];
const SAO_PAULO = "America/Sao_Paulo";
const DAILY = plan(["08:00"]);
const TWICE = plan(["08:00", "20:00"]);
const FOUR = plan(["06:00", "12:00", "18:00", "23:59"]);
const WEDNESDAY = plan(["08:00"], { daysOfWeek: "3" });
const EVERY = (days: number) => plan(["08:00"], { rollingIntervalDays: days });

describe.each(["2026-01-05", "2026-07-08"])("a plan from %s on", (start) => {
  it.each<[string, string, string, string, object[]]>([
    ["daily", "08:00", BERLIN, ATHENS, [DAILY]],
    ["daily", "08:00", BERLIN, LONDON, [DAILY]],
    ["daily", "08:00", BERLIN, NEW_YORK, [DAILY]],
    ["daily", "08:00", BERLIN, ANGELES, [DAILY]],
    ["daily", "08:00", NEW_YORK, TOKYO, [DAILY]],
    ["daily", "08:00", HONOLULU, AUCKLAND, [DAILY]],
    ["daily, eleven hours on", "08:00", AUCKLAND, LONDON, [DAILY]],
    ["twice a day", "20:00", BERLIN, TOKYO, [TWICE]],
    ["four times a day", "12:00", BERLIN, ATHENS, [FOUR]],
    ["on Wednesdays", "08:00", TOKYO, ANGELES, [WEDNESDAY]],
    ["on Wednesdays", "08:00", AUCKLAND, HONOLULU, [WEDNESDAY]],
    ["every 7 days", "08:00", AUCKLAND, HONOLULU, [EVERY(7)]],
    // Another plan's time says nothing about this one.
    [
      "on Wednesdays beside another",
      "08:00",
      BERLIN,
      NEW_YORK,
      [WEDNESDAY, plan(["02:00"])],
    ],
  ])("%s: %s of %s is taken in %s", async (_, time, home, zone, schedules) => {
    plans(start, ...schedules);
    moved(home, zone);
    readIntakes.mockResolvedValue([
      row(home, {
        scheduledFor: local(home, time),
        takenAt: local(home, time),
      }),
    ]);
    expect(await asked(zone, false, time)).toMatchObject({ id: "row" });
  });

  it.each<[string, string, string, string, object[]]>([
    ["daily", "08:00", AUCKLAND, HONOLULU, [DAILY]],
    ["daily", "08:00", TOKYO, ANGELES, [DAILY]],
    // Exactly halfway between two doses: the later one is open.
    ["daily, twelve hours on", "08:00", TOKYO, SAO_PAULO, [DAILY]],
    ["twice a day, six hours on", "08:00", BERLIN, NEW_YORK, [TWICE]],
    ["twice a day, nine hours on", "08:00", BERLIN, ANGELES, [TWICE]],
    ["four times a day, six hours on", "12:00", BERLIN, NEW_YORK, [FOUR]],
    ["every day from the last dose", "08:00", AUCKLAND, HONOLULU, [EVERY(1)]],
  ])("%s: %s of %s is due in %s", async (_, time, home, zone, schedules) => {
    plans(start, ...schedules);
    moved(home, zone);
    readIntakes.mockResolvedValue([
      row(home, {
        scheduledFor: local(home, time),
        takenAt: local(home, time),
      }),
    ]);
    expect(await asked(zone, false, time)).toBeNull();
  });
});

it("finds a skipped dose only when asked for it", async () => {
  moved("Europe/Berlin", "Europe/Athens");
  readIntakes.mockResolvedValue([
    row("Europe/Berlin", { takenAt: null, skipped: true }),
  ]);
  expect(await asked("Europe/Athens")).toBeNull();
  expect(await asked("Europe/Athens", true)).toMatchObject({ id: "row" });
});

it("leaves an extra dose out", async () => {
  moved("Europe/Berlin", "Europe/Athens");
  readIntakes.mockResolvedValue([
    row("Europe/Berlin", { attributionSource: "USER_PIN" }),
  ]);
  expect(await asked("Europe/Athens")).toBeNull();
});
