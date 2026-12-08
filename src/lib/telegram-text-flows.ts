/**
 * The plain-text flows the bot answers with a message of its own: the on-demand
 * evening digest, a greeting, and "taken <name>" / "принял <лекарство>". Each
 * returns whether it handled the text; `handleTextMessage` asks them in order
 * and falls through to the menu and the Coach agent when none claims it.
 */
import { textEquals } from "@/lib/db-like";
import { prisma } from "@/lib/db";
import type { Locale } from "@/lib/i18n/config";
import type { getServerTranslator } from "@/lib/i18n/server-translator";
import { foldForMatch } from "@/lib/i18n/fold-for-match";
import { GREETING_WORDS } from "@/lib/telegram-bare-words";
import { isTelegramCapturableType } from "@/lib/measurements/create-from-telegram";
import { scheduleTelegramAutoDelete } from "@/lib/telegram-cleanup";
import { sendTelegramMessage } from "@/lib/telegram";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { replyWithAgent } from "@/lib/telegram-agent";
import { sendEveningDigest } from "@/lib/telegram-digest";
import {
  findTelegramDoseMedication,
  listTelegramDoseMedications,
} from "@/lib/telegram-dose-medications";

const intakeKeyword = /^(?:genommen|taken|принял[аи]?|выпил[аи]?)(?=\s|$)/i;

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function isBareCommandWord(text: string, words: readonly string[]): boolean {
  const folded = foldForMatch(text);
  return folded !== "" && words.includes(folded);
}

export interface TextFlowContext {
  text: string;
  messageId?: number;
  updateId?: number;
  user: {
    id: string;
    timezone: string | null;
    locale: string | null;
    telegramChatId?: string | null;
    telegramBotToken?: string | null;
  };
  locale: Locale;
  t: ReturnType<typeof getServerTranslator>["t"];
  botToken: string;
  chatId: string;
  message: { message_id?: number } | undefined;
}

export async function handleDigestCommand(
  ctx: TextFlowContext,
): Promise<boolean> {
  const { text, botToken, chatId, message } = ctx;
  const user = ctx.user;
  const userId = user.id;
  const commandMsgId = message?.message_id;
  const slash = /^\/[a-z]+/i.exec(text)?.[0].toLowerCase();
  void message;
  if (slash === "/digest") {
    const outcome = await sendEveningDigest(
      {
        id: userId,
        telegramChatId: chatId,
        telegramBotToken: user.telegramBotToken ?? null,
        timezone: user.timezone,
        locale: user.locale,
      },
      { force: true },
    );
    const note =
      outcome.status === "no-pending"
        ? "✅ На сегодня всё отмечено."
        : outcome.status === "sent"
          ? `🌙 Отправил итог дня (не отмечено: ${outcome.pending}).`
          : "Не смог собрать итог дня.";
    const resp = await sendTelegramMessage(botToken, chatId, note);
    const toDelete = [commandMsgId, resp.messageId].filter(
      (id): id is number => id != null,
    );
    if (toDelete.length > 0) {
      await scheduleTelegramAutoDelete(userId, chatId, toDelete);
    }
    return true;
  }

  return false;
}

export async function handleGreeting(ctx: TextFlowContext): Promise<boolean> {
  const { text, botToken, chatId, message } = ctx;
  const user = ctx.user;
  const userId = user.id;
  if (isBareCommandWord(text, GREETING_WORDS)) {
    const userMsgId = message?.message_id;
    const reply = text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
    const resp = await sendTelegramMessage(botToken, chatId, `${reply}! 👋`);
    const toDelete = [userMsgId, resp.messageId].filter(
      (id): id is number => id != null,
    );
    if (toDelete.length > 0) {
      await scheduleTelegramAutoDelete(userId, chatId, toDelete);
    }
    return true;
  }

  return false;
}

export async function handleIntakeText(ctx: TextFlowContext): Promise<boolean> {
  const { text, locale, t, botToken, chatId, message, updateId } = ctx;
  const user = ctx.user;
  const userId = user.id;
  const timezone = user.timezone;
  const userMsgId = message?.message_id;
  const nameInput = text.replace(intakeKeyword, "").trim();

  let medicationId: string | null = null;
  if (nameInput) {
    // An exact name resolves through the same module-gated resolver every
    // button path uses; anything else ("принял метформин" for "Метформин",
    // "триттико" for "Триттико (тразодон)") falls back to a folded
    // containment match over the tracked list.
    const exactName = await findTelegramDoseMedication(userId, user.timezone, {
      name: textEquals(nameInput),
    });
    if (exactName) {
      medicationId = exactName.id;
    }
    const candidates = exactName
      ? []
      : await listTelegramDoseMedications(userId, user.timezone);
    const folded = foldForMatch(nameInput);
    const partial =
      folded === ""
        ? undefined
        : candidates.find((med) => {
            const name = foldForMatch(med.name);
            return name.includes(folded) || folded.includes(name);
          });
    medicationId = medicationId ?? partial?.id ?? null;
  } else {
    const meds = await listTelegramDoseMedications(userId, user.timezone);
    if (meds.length === 1) {
      medicationId = meds[0].id;
    } else {
      const resp = await sendTelegramMessage(
        botToken,
        chatId,
        t("telegram.askMedicationName"),
      );
      const toDelete = [userMsgId, resp.messageId].filter(
        (id): id is number => id != null,
      );
      if (toDelete.length > 0) {
        await scheduleTelegramAutoDelete(userId, chatId, toDelete);
      }
      return true;
    }
  }

  if (!medicationId) {
    const resp = await sendTelegramMessage(
      botToken,
      chatId,
      t("telegram.medicationNotFoundExact"),
    );
    const toDelete = [userMsgId, resp.messageId].filter(
      (id): id is number => id != null,
    );
    if (toDelete.length > 0) {
      await scheduleTelegramAutoDelete(userId, chatId, toDelete);
    }
    return true;
  }

  const idempotencyKey = `telegram:text:${updateId ?? 0}:${medicationId}`.slice(
    0,
    128,
  );
  const result = await markMedicationTaken(
    userId,
    medicationId,
    idempotencyKey,
    locale,
    user.timezone,
  );
  const resp = await sendTelegramMessage(
    botToken,
    chatId,
    result.ok
      ? `✅ ${escapeHtml(result.message)}`
      : `⚠️ ${escapeHtml(result.message)}`,
  );
  const toDelete = [userMsgId, resp.messageId].filter(
    (id): id is number => id != null,
  );
  if (toDelete.length > 0) {
    await scheduleTelegramAutoDelete(userId, chatId, toDelete);
  }
  return true;
}
