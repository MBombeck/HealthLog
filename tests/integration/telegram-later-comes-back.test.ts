/**
 * "Later" on a Telegram reminder brings the reminder back when it says so.
 *
 * A reminder goes out in its own hour only, so one put off by three hours came
 * due outside that hour and waited for the next day; a mood prompt put off by
 * an hour came back at the next tick, or not at all.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { encrypt } from "@/lib/crypto";
import { runMeasurementReminderTick } from "@/lib/jobs/measurement-reminder";
import { runMoodReminderTick } from "@/lib/jobs/mood-reminder";
import { handleCallback } from "@/lib/telegram-webhook-handlers";

import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<typeof import("@/lib/telegram")>()),
  answerTelegramCallbackQuery: vi.fn(async () => {}),
  deleteMessage: vi.fn(async () => {}),
}));

const MIN = 60_000;
/** 09:06 in Berlin, a tick inside the hour of a reminder set to nine. */
const FIRST = new Date("2026-06-15T07:06:00.000Z");
const after = (minutes: number) => new Date(FIRST.getTime() + minutes * MIN);
let userId: string;
let delivers: boolean;
const sent: Date[] = [];
const isModuleEnabled = async () => true;

const send = (now: Date) => async () => {
  if (delivers) sent.push(now);
  return {
    dispatched: delivers,
    channelsAttempted: 1,
    channelsSucceeded: delivers ? 1 : 0,
  };
};
const checkups = (now: Date) =>
  runMeasurementReminderTick(getPrismaClient(), now, {
    dispatch: send(now),
    isModuleEnabled,
  });
const moods = (now: Date) =>
  runMoodReminderTick(getPrismaClient(), now, {
    dispatch: send(now),
    isModuleEnabled,
  });

async function tap(data: string, at: Date) {
  vi.setSystemTime(at);
  await handleCallback({
    update_id: 1,
    callback_query: {
      id: "tap",
      data,
      message: { message_id: 5, chat: { id: 7777 }, from: { id: 1 } },
    },
  });
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIRST);
  sent.length = 0;
  delivers = true;
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const user = await prisma.user.create({
    data: {
      username: "later",
      email: "later@example.test",
      timezone: "Europe/Berlin",
      telegramEnabled: true,
      telegramChatId: "7777",
      telegramBotToken: encrypt("1:bot"),
      moodReminderEnabled: true,
      notificationPrefs: { mood: { reminderHour: 9 } },
    },
  });
  userId = user.id;
  return () => {
    vi.useRealTimers();
  };
});

const checkup = (cadence: { intervalDays?: number; rrule?: string }) =>
  getPrismaClient().measurementReminder.create({
    data: {
      userId,
      label: "Weigh in",
      measurementType: "WEIGHT",
      notifyHour: 9,
      createdAt: new Date("2026-06-01T07:00:00.000Z"),
      nextDueAt: new Date("2026-06-15T07:00:00.000Z"),
      ...cadence,
    },
  });

describe("a check-up put off by three hours", () => {
  it.each([{ intervalDays: 7 }, { rrule: "FREQ=DAILY" }])(
    "comes back after three hours, once: %o",
    async (cadence) => {
      const { id } = await checkup(cadence);
      await checkups(FIRST);
      expect(sent).toEqual([FIRST]);
      await tap(`measure_later:${id}:180`, after(10));
      for (const minutes of [15, 120, 180]) await checkups(after(minutes));
      expect(sent).toHaveLength(1);
      for (const minutes of [195, 210, 225]) await checkups(after(minutes));
      expect(sent).toEqual([FIRST, after(195)]);
    },
  );
});

it("a daily check-up put off today is asked for again tomorrow", async () => {
  const { id } = await checkup({ intervalDays: 1 });
  await checkups(FIRST);
  await tap(`measure_later:${id}:180`, after(10));
  await checkups(after(195));
  await checkups(after(24 * 60));
  expect(sent).toEqual([FIRST, after(195), after(24 * 60)]);
});

describe("a failed delivery", () => {
  it("of a check-up is tried again within the hour", async () => {
    await checkup({ intervalDays: 7 });
    delivers = false;
    await checkups(FIRST);
    delivers = true;
    await checkups(after(15));
    expect(sent).toEqual([after(15)]);
  });

  it("of a visit reminder is tried again within the hour, not for ever", async () => {
    const prisma = getPrismaClient();
    const visit = await prisma.measurementReminder.create({
      data: {
        userId,
        label: "Eye doctor",
        origin: "ENCOUNTER",
        notifyHour: 9,
        anchorDate: new Date("2026-06-16T07:00:00.000Z"),
        nextDueAt: new Date("2026-06-15T07:00:00.000Z"),
      },
    });
    delivers = false;
    await checkups(FIRST);
    delivers = true;
    await checkups(after(15));
    expect(sent).toEqual([after(15)]);

    sent.length = 0;
    await prisma.notificationEvent.deleteMany({});
    await prisma.measurementReminder.update({
      where: { id: visit.id },
      data: { nextDueAt: visit.nextDueAt },
    });
    delivers = false;
    await checkups(FIRST);
    await checkups(after(60));
    delivers = true;
    await checkups(after(75));
    expect(sent).toEqual([]);
  });
});

describe("a mood prompt put off by an hour", () => {
  it("comes back after the hour, once, and not before", async () => {
    await moods(FIRST);
    await tap("mood_later:120", after(10));
    for (const minutes of [15, 30, 45, 60]) await moods(after(minutes));
    expect(sent).toEqual([FIRST]);
    for (const minutes of [75, 90, 105]) await moods(after(minutes));
    expect(sent).toEqual([FIRST, after(75)]);
  });

  it("stays away once the mood is logged", async () => {
    await moods(FIRST);
    await tap("mood_later:60", after(10));
    await getPrismaClient().moodEntry.create({
      data: {
        userId,
        date: "2026-06-15",
        mood: "GUT",
        score: 4,
        moodLoggedAt: after(20),
      },
    });
    await moods(after(75));
    expect(sent).toEqual([FIRST]);
  });
});
