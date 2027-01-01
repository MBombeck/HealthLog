/**
 * A late evening dose of a plan nobody touched is reminded like one at noon,
 * across midnight and in the nights the clocks change. A dose of 23:45 left
 * open was neither called missed nor recorded as missed, because yesterday's
 * doses were dropped as if their plan had ended.
 *
 * A daily dose already overdue as the day ends stays quiet overnight: 21:00 and
 * 22:30 get no word about having been missed.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn().mockResolvedValue({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  }),
}));

import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { localHmAsUtc } from "@/lib/tz/local-day";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

const PLANS = [
  { name: "daily", every: 1, rule: () => ({ rrule: "FREQ=DAILY" }) },
  {
    name: "one weekday",
    every: 7,
    rule: (day: Date) => ({
      rrule: `FREQ=WEEKLY;BYDAY=${WEEKDAYS[day.getUTCDay()]}`,
    }),
  },
  {
    name: "every 2 days",
    every: 2,
    rule: () => ({ rrule: "FREQ=DAILY;INTERVAL=2" }),
  },
  ...[1, 3, 7].map((every) => ({
    name: `${every} days from the last dose`,
    every,
    rule: () => ({ rollingIntervalDays: every }),
  })),
];
// The evening before the clocks go back, and before they go forward.
const NIGHTS = ["2026-07-08", "2026-10-24", "2027-03-27"];
const TIMES = ["12:00", "21:00", "22:30", "23:45", "00:15"];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

it.each(
  PLANS.flatMap((plan) =>
    NIGHTS.flatMap((day) => TIMES.map((time) => ({ plan, day, time }))),
  ),
)("$plan.name, $day $time", async ({ plan, day, time }) => {
  const prisma = getPrismaClient();
  const noon = new Date(`${day}T12:00:00Z`);
  const [hour, minute] = time.split(":").map(Number);
  const slotBack = (days: number) =>
    localHmAsUtc(new Date(+noon - days * DAY), TZ, hour!, minute!);
  const slot = slotBack(0);
  const user = await prisma.user.create({
    data: {
      username: "late-dose",
      email: "late-dose@example.test",
      timezone: TZ,
      locale: "en",
    },
  });
  const { id: medicationId } = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Evening tablet",
      dose: "1 tablet",
      // Two and seven days both land on the day.
      startsOn: new Date(+new Date(`${day}T00:00:00Z`) - 14 * DAY),
      createdAt: slotBack(15),
      schedules: {
        create: {
          windowStart: time,
          windowEnd: time,
          timesOfDay: [time],
          scheduleType: "SCHEDULED",
          ...plan.rule(noon),
        },
      },
    },
  });
  await prisma.medicationIntakeEvent.createMany({
    data: [1, 2].map((n) => ({
      userId: user.id,
      medicationId,
      scheduledFor: slotBack(n * plan.every),
      takenAt: slotBack(n * plan.every),
      source: "WEB" as const,
    })),
  });

  const sent: string[] = [];
  for (let t = +slot - 30 * MINUTE; t <= +slot + 12 * 60 * MINUTE;) {
    vi.mocked(dispatchNotification).mockClear();
    vi.setSystemTime(new Date(t));
    await handleReminderCheck([]);
    for (const [{ metadata }] of vi.mocked(dispatchNotification).mock.calls) {
      expect(metadata).toMatchObject({ scheduledAt: slot.toISOString() });
      sent.push(`${(t - +slot) / MINUTE} ${metadata?.phase}`);
    }
    t += 15 * MINUTE;
  }
  const missed = await prisma.medicationIntakeEvent.findMany({
    where: { medicationId, takenAt: null },
  });

  const isQuiet = plan.every > 1 || ["21:00", "22:30"].includes(time);
  expect(sent).toEqual([
    "0 GREEN",
    "30 YELLOW",
    ...(plan.every > 1 ? [] : ["75 ORANGE"]),
    ...(isQuiet ? [] : ["255 RED"]),
  ]);
  expect(missed.map((row) => +row.scheduledFor)).toEqual(
    isQuiet ? [] : [+slot],
  );
});
