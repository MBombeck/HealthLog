/** A reply to the value prompt that is no number leaves room for the right one. */
import { beforeEach, expect, it, vi } from "vitest";

import { encrypt } from "@/lib/crypto";
import {
  handleCallback,
  handleTextMessage,
} from "@/lib/telegram-webhook-handlers";

import { getPrismaClient, truncateAllTables } from "./setup";

const said = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<typeof import("@/lib/telegram")>()),
  answerTelegramCallbackQuery: vi.fn(async () => {}),
  deleteMessage: vi.fn(async () => {}),
  sendTelegramMessage: vi.fn(async (_b: string, _c: string, text: string) => {
    said.push(text);
    return { ok: true, messageId: 100 + said.length };
  }),
}));

let n = 10;
/** Send a message, and count what the bot answers to it. */
async function reply(text: string, to?: number) {
  const before = said.length;
  await handleTextMessage({
    update_id: ++n,
    message: {
      message_id: ++n,
      chat: { id: 7777 },
      from: { id: 1 },
      text,
      ...(to ? { reply_to_message: { message_id: to } } : {}),
    },
  } as Parameters<typeof handleTextMessage>[0]);
  return said.slice(before);
}

beforeEach(async () => {
  said.length = 0;
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const user = await prisma.user.create({
    data: {
      username: "typo",
      email: "typo@example.test",
      timezone: "Europe/Berlin",
      telegramEnabled: true,
      telegramChatId: "7777",
      telegramBotToken: encrypt("1:bot"),
    },
  });
  const { id } = await prisma.measurementReminder.create({
    data: {
      userId: user.id,
      label: "Weigh in",
      measurementType: "WEIGHT",
      notifyHour: 9,
      intervalDays: 7,
      nextDueAt: new Date(Date.now() - 60_000),
    },
  });
  await handleCallback({
    update_id: 1,
    callback_query: {
      id: "tap",
      data: `measure_done:${id}`,
      message: { message_id: 5, chat: { id: 7777 }, from: { id: 1 } },
    },
  } as Parameters<typeof handleCallback>[0]);
  expect(said).toHaveLength(1);
});
const stored = async () =>
  (await getPrismaClient().measurement.findMany()).map((m) => m.value);

it("control: the right number at once is stored", async () => {
  expect(await reply("82.4", 101)).toHaveLength(1);
  expect(await stored()).toEqual([82.4]);
});

it.each(["82.4 lb", "8240"])(
  "after %s the right number to the prompt is stored",
  async (wrong) => {
    const hint = await reply(wrong, 101);
    expect(hint).toHaveLength(1);
    expect(await stored()).toEqual([]);
    const second = await reply("82.4", 101);
    expect.soft(second, "the bot answers").toHaveLength(1);
    expect(await stored()).toEqual([82.4]);
  },
);

it("the right number as a reply to the hint is stored", async () => {
  await reply("82.4 lb", 101);
  const second = await reply("82.4", 102);
  expect.soft(second, "the bot answers").toHaveLength(1);
  expect(await stored()).toEqual([82.4]);
});

it.each(["82,4", "82.4 kg", "82,4kg", "82.4 KG"])(
  "%s is taken as it stands, the question named the unit",
  async (typed) => {
    expect(await reply(typed, 101)).toHaveLength(1);
    expect(await stored()).toEqual([82.4]);
  },
);

it("an answer is stored once, whichever message is answered again", async () => {
  await reply("eighty", 101);
  await reply("82.4", 102);
  for (const to of [101, 102]) {
    expect(await reply("83.1", to)).toHaveLength(0);
  }
  expect(await stored()).toEqual([82.4]);
  expect(await getPrismaClient().telegramPromptContext.count()).toBe(0);
});

it("two right answers at the same moment store one reading", async () => {
  await reply("eighty", 101);
  await Promise.allSettled([reply("82.4", 101), reply("82.4", 102)]);
  expect(await stored()).toEqual([82.4]);
});

it("an expired question stays closed after a wrong answer", async () => {
  await reply("eighty", 101);
  await getPrismaClient().telegramPromptContext.updateMany({
    data: { expiresAt: new Date(Date.now() - 1_000) },
  });
  expect(await reply("82.4", 102)).toHaveLength(1);
  expect(await stored()).toEqual([]);
  expect(await getPrismaClient().telegramPromptContext.count()).toBe(0);
});
