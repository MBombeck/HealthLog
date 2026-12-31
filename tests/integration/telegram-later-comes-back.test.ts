/**
 * "Later" on a Telegram reminder brings the reminder back when it says so.
 *
 * A reminder goes out in its own hour only, so one put off by three hours came
 * due outside that hour and waited for the next day; a mood prompt put off by
 * an hour came back at the next tick, or not at all.
 */
import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { encrypt } from "@/lib/crypto";
import { runMeasurementReminderTick } from "@/lib/jobs/measurement-reminder";
import { runMoodReminderTick } from "@/lib/jobs/mood-reminder";
import { satisfyReminder } from "@/lib/measurement-reminders/satisfy";
import { recordChannelTransientFailure } from "@/lib/notifications/channel-state";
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

describe("later on a message whose check-up was answered since", () => {
  const row = (id: string) =>
    getPrismaClient().measurementReminder.findUniqueOrThrow({ where: { id } });

  it.each([
    // Read by the watch before the reminder went out, synced after it.
    { answer: "a reading dated before the message", at: -30 },
    { answer: "a reading dated after it", at: 20 },
  ])("leaves its next date alone: $answer", async ({ at }) => {
    const { id } = await checkup({ intervalDays: 7 });
    await checkups(FIRST);
    vi.setSystemTime(after(30));
    await satisfyReminder(
      getPrismaClient(),
      await row(id),
      "Europe/Berlin",
      after(at),
      "auto_measurement",
    );
    const { nextDueAt } = await row(id);
    await tap(`measure_later:${id}:180`, after(40));
    expect(await row(id)).toMatchObject({ nextDueAt, snoozedUntil: null });
    for (const minutes of [220, 235]) await checkups(after(minutes));
    expect(sent).toEqual([FIRST]);
  });

  it("still puts off the next one", async () => {
    const { id } = await checkup({ intervalDays: 1 });
    await checkups(FIRST);
    vi.setSystemTime(after(30));
    await satisfyReminder(
      getPrismaClient(),
      await row(id),
      "Europe/Berlin",
      after(20),
      "auto_measurement",
    );
    const next = after(24 * 60);
    await checkups(next);
    await tap(`measure_later:${id}:180`, after(24 * 60 + 10));
    expect((await row(id)).snoozedUntil).toEqual(after(24 * 60 + 190));
  });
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

  // Yesterday's prompt, tapped today. Its hour is 09:00 to 10:00.
  it.each([
    ["half past eight", -90, -30],
    ["five to nine", -71, 0],
    ["the middle of the hour", -30, 30],
  ])("comes once when it is due at %s", async (_, tapped, comes) => {
    const day = 24 * 60;
    await moods(FIRST);
    await tap("mood_later:60", after(day + tapped));
    for (let minutes = -30; minutes <= 120; minutes += 15) {
      await moods(after(day + minutes));
    }
    expect(sent).toEqual([FIRST, after(day + comes)]);
  });

  // The prompt of a late hour comes back on the next day, and is not that
  // day's own prompt. One set to midnight comes back before its next one.
  it.each([
    [23, 14 * 60, [0, 75, 24 * 60]],
    [0, 15 * 60, [0, 75, 24 * 60]],
    [0, 15 * 60 - 24 * 60, [0, 22 * 60 + 60, 48 * 60], 22 * 60],
  ])(
    "set to %i o'clock still asks the evening after",
    async (reminderHour, first, comes, tapped = 5) => {
      await getPrismaClient().user.update({
        where: { id: userId },
        data: { notificationPrefs: { mood: { reminderHour } } },
      });
      await moods(after(first));
      await tap("mood_later:60", after(first + tapped));
      const last = comes[comes.length - 1]!;
      for (let m = tapped + 10; m <= last + 45; m += 5) {
        if (m % 15 === 0) await moods(after(first + m));
      }
      expect(sent).toEqual(comes.map((m) => after(first + m)));
    },
  );

  it("is sent by one of two workers", async () => {
    await moods(FIRST);
    await tap("mood_later:60", after(10));
    // The second worker's tick runs while the first one is still sending.
    await runMoodReminderTick(getPrismaClient(), after(75), {
      isModuleEnabled,
      dispatch: async () => {
        await moods(after(75));
        return send(after(75))();
      },
    });
    expect(sent).toEqual([FIRST, after(75)]);
  });

  it("is tried again when it could not be delivered", async () => {
    await moods(FIRST);
    await tap("mood_later:60", after(10));
    delivers = false;
    await moods(after(75));
    delivers = true;
    await moods(after(90));
    await moods(after(105));
    expect(sent).toEqual([FIRST, after(90)]);
  });

  it("stays away once the mood is logged after midnight", async () => {
    const prisma = getPrismaClient();
    await prisma.user.update({
      where: { id: userId },
      data: { notificationPrefs: { mood: { reminderHour: 23 } } },
    });
    // 23:06 in Berlin.
    const prompt = after(14 * 60);
    await moods(prompt);
    expect(sent).toEqual([prompt]);
    await tap("mood_later:60", after(14 * 60 + 20));
    await prisma.moodEntry.create({
      data: {
        userId,
        date: "2026-06-16",
        mood: "GUT",
        score: 4,
        moodLoggedAt: after(15 * 60 + 5),
      },
    });
    for (const minutes of [15, 30, 45]) {
      await moods(after(15 * 60 + minutes));
    }
    expect(sent).toEqual([prompt]);
  });
});

describe("a channel that keeps failing", () => {
  it("counts one failure for one notice, however often it is tried", async () => {
    const prisma = getPrismaClient();
    const channel = await prisma.notificationChannel.create({
      data: { userId, type: "NTFY", config: "x" },
    });
    const fail = (noticeKey: string, minutes: number) =>
      recordChannelTransientFailure(
        { id: channel.id, userId, type: "NTFY", noticeKey },
        { reason: "ntfy_500" },
        after(minutes),
      );
    const failures = async () =>
      (
        await prisma.notificationChannel.findUniqueOrThrow({
          where: { id: channel.id },
        })
      ).consecutiveFailures;
    for (const minutes of [0, 15, 30, 45]) await fail("check-up", minutes);
    expect(await failures()).toBe(1);
    await fail("dose", 45);
    expect(await failures()).toBe(2);
    await fail("check-up", 24 * 60);
    expect(await failures()).toBe(3);

    // The notice is a person's text: neither it nor a hash anybody can
    // compute from it may be read in the ledger.
    const ledger = JSON.stringify(await prisma.notificationEvent.findMany());
    expect(ledger).toContain("CHANNEL_FAILURE");
    expect(ledger).not.toContain("check-up");
    expect(ledger).not.toContain(
      createHash("sha256").update("check-up").digest("hex"),
    );
  });
});
