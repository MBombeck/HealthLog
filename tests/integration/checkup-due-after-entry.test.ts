/**
 * A check-up answered by hand stops being due with the save that answers it.
 *
 * The page refetches its due counts the moment a save returns, and the
 * resolver used to run seconds later in the worker, so the navigation and the
 * start page went on asking for the measurement just made. No worker runs
 * here: whatever is resolved, the route resolved it.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { encrypt } from "@/lib/crypto";
import { satisfyDueReminders } from "@/lib/measurement-reminders/satisfy-due";
import {
  handleCallback,
  handleTextMessage,
} from "@/lib/telegram-webhook-handlers";

import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

const PROMPT_ID = 77;
vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<typeof import("@/lib/telegram")>()),
  answerTelegramCallbackQuery: vi.fn(async () => {}),
  deleteMessage: vi.fn(async () => {}),
  sendTelegramMessage: vi.fn(async () => ({ ok: true, messageId: PROMPT_ID })),
}));

const DAY_MS = 86_400_000;
let userId: string;

beforeEach(async () => {
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  cookieJar.clear();
  headerJar.clear();
  const user = await prisma.user.create({
    data: {
      username: "checkup-entry",
      email: "checkup-entry@example.test",
      timezone: "Europe/Berlin",
    },
  });
  userId = user.id;
  const session = await prisma.session.create({
    data: { userId, expiresAt: new Date(Date.now() + DAY_MS) },
  });
  cookieJar.set("healthlog_session", session.id);
});

async function dueReminder(measurementType: "WEIGHT" | null) {
  return getPrismaClient().measurementReminder.create({
    data: {
      userId,
      label: "Check-up",
      measurementType,
      intervalDays: 7,
      notifyHour: 9,
      createdAt: new Date(Date.now() - 20 * DAY_MS),
      nextDueAt: new Date(Date.now() - DAY_MS),
    },
  });
}

async function post(
  route: { POST: unknown },
  path: string,
  body: unknown,
): Promise<number> {
  const response = await (
    route.POST as (request: NextRequest) => Promise<Response>
  )(
    new NextRequest(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return response.status;
}

const nextDue = async (id: string) =>
  (
    await getPrismaClient().measurementReminder.findUniqueOrThrow({
      where: { id },
    })
  ).nextDueAt;

describe("a check-up answered by hand", () => {
  it("is no longer due when the measurement's save returns", async () => {
    const reminder = await dueReminder("WEIGHT");
    const status = await post(
      await import("@/app/api/measurements/route"),
      "/api/measurements",
      {
        type: "WEIGHT",
        value: 80,
        measuredAt: new Date(Date.now() - 60_000).toISOString(),
      },
    );
    expect(status).toBe(201);
    expect((await nextDue(reminder.id))!.getTime()).toBeGreaterThan(Date.now());
  });

  // The card saves the reading and then marks the check-up done; released
  // apps do the same through /complete.
  it.each([
    [
      "satisfy",
      () => import("@/app/api/measurement-reminders/[id]/satisfy/route"),
    ],
    [
      "complete",
      () => import("@/app/api/measurement-reminders/[id]/complete/route"),
    ],
  ])("is one completion when the card then calls /%s", async (_name, load) => {
    const prisma = getPrismaClient();
    const reminder = await dueReminder("WEIGHT");
    const measuredAt = new Date(Date.now() - 60_000);
    await post(
      await import("@/app/api/measurements/route"),
      "/api/measurements",
      {
        type: "WEIGHT",
        value: 80,
        measuredAt: measuredAt.toISOString(),
      },
    );
    const { POST } = await load();
    const response = await POST(
      new NextRequest(
        `http://localhost/api/measurement-reminders/${reminder.id}`,
        {
          method: "POST",
        },
      ),
      { params: Promise.resolve({ id: reminder.id }) },
    );
    expect(response.status).toBe(200);
    await satisfyDueReminders(prisma, userId);

    const events = await prisma.measurementReminderEvent.findMany({
      where: { reminderId: reminder.id },
      select: { source: true, onTime: true, occurredAt: true },
    });
    expect(events).toEqual([
      { source: "auto_measurement", onTime: false, occurredAt: measuredAt },
    ]);
  });

  it("still takes a done by hand when an old reading left it due", async () => {
    const reminder = await dueReminder("WEIGHT");
    await post(
      await import("@/app/api/measurements/route"),
      "/api/measurements",
      {
        type: "WEIGHT",
        value: 80,
        measuredAt: new Date(Date.now() - 10 * DAY_MS).toISOString(),
      },
    );
    expect((await nextDue(reminder.id))!.getTime()).toBeLessThan(Date.now());
    const { POST } =
      await import("@/app/api/measurement-reminders/[id]/satisfy/route");
    await POST(new NextRequest("http://localhost/x", { method: "POST" }), {
      params: Promise.resolve({ id: reminder.id }),
    });
    expect((await nextDue(reminder.id))!.getTime()).toBeGreaterThan(Date.now());
  });

  it("is no longer due when the lab value's save returns", async () => {
    const reminder = await dueReminder(null);
    const status = await post(
      await import("@/app/api/labs/route"),
      "/api/labs",
      {
        analyte: "Ferritin",
        value: 80,
        unit: "ng/mL",
        takenAt: new Date(Date.now() - 60_000).toISOString(),
      },
    );
    expect(status).toBe(201);
    expect((await nextDue(reminder.id))!.getTime()).toBeGreaterThan(Date.now());
  });

  // The other order: the bot marks the check-up done and then asks for the
  // value, so the reading is newer than the completion it belongs to.
  describe("answered in Telegram", () => {
    const chat = { id: 4711 };

    async function tapDoneAndAnswer(answeredAfterMs = 0) {
      const prisma = getPrismaClient();
      await prisma.user.update({
        where: { id: userId },
        data: {
          telegramEnabled: true,
          telegramChatId: String(chat.id),
          telegramBotToken: encrypt("1:test"),
        },
      });
      const reminder = await dueReminder("WEIGHT");
      await handleCallback({
        update_id: 1,
        callback_query: {
          id: "tap",
          data: `measure_done:${reminder.id}`,
          message: { message_id: 5, chat },
        },
      });
      // The answer comes later than the tap: move the tap back instead.
      const tapped = new Date(Date.now() - answeredAfterMs);
      await prisma.measurementReminder.update({
        where: { id: reminder.id },
        data: { lastSatisfiedAt: tapped },
      });
      await prisma.measurementReminderEvent.updateMany({
        where: { reminderId: reminder.id },
        data: { createdAt: tapped, occurredAt: tapped },
      });
      await handleTextMessage({
        update_id: 2,
        message: {
          message_id: 78,
          text: "80",
          chat,
          reply_to_message: { message_id: PROMPT_ID },
        },
      });
      // The worker behind the entry finds nothing more to do.
      await satisfyDueReminders(prisma, userId);
      return reminder.id;
    }

    const eventsOf = (reminderId: string) =>
      getPrismaClient().measurementReminderEvent.findMany({
        where: { reminderId },
        select: { source: true, onTime: true },
      });

    it.each([0, 29 * 60_000])(
      "is one completion when the value follows the tap after %i ms",
      async (answeredAfterMs) => {
        const id = await tapDoneAndAnswer(answeredAfterMs);
        const stored = await getPrismaClient().measurement.findFirstOrThrow({
          where: { userId, type: "WEIGHT", source: "TELEGRAM" },
        });
        expect(await eventsOf(id)).toEqual([
          { source: "telegram", onTime: false },
        ]);
        const reminder =
          await getPrismaClient().measurementReminder.findUniqueOrThrow({
            where: { id },
          });
        expect(reminder.lastSatisfiedAt).toEqual(stored.measuredAt);
        expect(reminder.nextDueAt!.getTime()).toBeGreaterThan(Date.now());
      },
    );

    it("counts a reading of the next hours as one more", async () => {
      const id = await tapDoneAndAnswer();
      await getPrismaClient().measurement.create({
        data: {
          userId,
          type: "WEIGHT",
          value: 81,
          unit: "kg",
          source: "WITHINGS",
          measuredAt: new Date(Date.now() + 3 * 3_600_000),
        },
      });
      await satisfyDueReminders(getPrismaClient(), userId);
      expect((await eventsOf(id)).map((e) => e.source)).toEqual([
        "telegram",
        "auto_measurement",
      ]);
    });
  });
});
