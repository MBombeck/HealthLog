/**
 * "aldım <name>" books a dose from Telegram however the person's phone wrote
 * the Turkish letters: PostgreSQL does not see "İ" and "i", or "ı" and "I",
 * as one letter, and neither does a pattern's `i` flag.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { encrypt } from "@/lib/crypto";
import { handleTextMessage } from "@/lib/telegram-webhook-handlers";

import { getPrismaClient, truncateAllTables } from "./setup";

const sent = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<typeof import("@/lib/telegram")>()),
  deleteMessage: vi.fn(async () => {}),
  sendTelegramMessage: vi.fn(
    async (_token: string, _chat: unknown, text: string) => {
      sent.push(text);
      return { ok: true, messageId: 9 };
    },
  ),
}));

const chat = { id: 4712 };
let userId: string;
let update = 0;

beforeEach(async () => {
  sent.length = 0;
  const prisma = getPrismaClient();
  await truncateAllTables(prisma);
  const user = await prisma.user.create({
    data: {
      username: "telegram-turkish",
      email: "telegram-turkish@example.test",
      timezone: "Europe/Istanbul",
      locale: "tr",
      telegramEnabled: true,
      telegramChatId: String(chat.id),
      telegramBotToken: encrypt("1:test"),
    },
  });
  userId = user.id;
  await prisma.medication.create({
    data: { userId, name: "İnderal", dose: "40 mg", asNeeded: true },
  });
});

async function say(text: string) {
  update += 1;
  await handleTextMessage({
    update_id: update,
    message: { message_id: update, text, chat },
  });
}

describe("Turkish words in Telegram", () => {
  it.each(["aldım İnderal", "aldim inderal", "ALDIM İNDERAL"])(
    "books the dose for %s",
    async (text) => {
      await say(text);
      const taken = await getPrismaClient().medicationIntakeEvent.count({
        where: { userId, takenAt: { not: null } },
      });
      expect(taken, sent.join()).toBe(1);
    },
  );

  it("books nothing for a word that only starts the same", async () => {
    await say("aldımsa İnderal");
    expect(await getPrismaClient().medicationIntakeEvent.count()).toBe(0);
  });

  it("answers a greeting in the reader's spelling", async () => {
    await say("SELAM");
    expect(sent[0]).toContain("Selam!");
  });
});
