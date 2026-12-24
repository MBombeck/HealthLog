/** A tap on the 1 to 5 buttons of a mood reminder in the Telegram chat. */
import { prisma } from "@/lib/db";
import type { ServerTranslator } from "@/lib/i18n/server-translator";
import { isModuleEnabled } from "@/lib/modules/gate";
import { logTelegramMood } from "@/lib/mood/create-from-telegram";
import {
  answerTelegramCallbackQuery,
  deleteMessage,
  sendTelegramMessage,
} from "@/lib/telegram";
import { scheduleTelegramAutoDelete } from "@/lib/telegram-cleanup";

export async function answerMoodTap({
  data,
  user,
  chatId,
  messageId,
  botToken,
  callbackId,
  t,
}: {
  data: string;
  user: { id: string; timezone: string | null };
  chatId: string;
  messageId: number | undefined;
  botToken: string;
  callbackId: string;
  t: ServerTranslator["t"];
}): Promise<void> {
  // The score is the ONLY accepted value; the user is the linked chat's,
  // never the payload's. The answer is a callback toast, no chat echo.
  const score = parseInt(data.slice("mood:".length).trim(), 10);
  if (!Number.isInteger(score) || score < 1 || score > 5) {
    await answerTelegramCallbackQuery(
      botToken,
      callbackId,
      t("telegram.errorInvalidAction"),
    );
    return;
  }

  // The prompt may be older than the switch: refuse, as the push does.
  if (!(await isModuleEnabled(user.id, "mood"))) {
    await answerTelegramCallbackQuery(
      botToken,
      callbackId,
      t("telegram.moodOff"),
    );
    return;
  }

  const msgId = messageId ?? "na";
  // Stable per-tap dedup id (Telegram redelivers non-200 updates). The
  // mood-create helper upserts on `(userId, source, externalId)`.
  const externalId = `telegram:mood:${chatId}:${msgId}:${score}`.slice(0, 120);

  const moodResult = await logTelegramMood({
    userId: user.id,
    score,
    tz: user.timezone,
    externalId,
  });

  await answerTelegramCallbackQuery(
    botToken,
    callbackId,
    t("telegram.moodLogged", { score: String(score) }),
  );
  // Delete the prompt immediately on a tap; the unanswered-prompt
  // scheduled deletion (written at send time) is then a harmless no-op.
  if (messageId) {
    await deleteMessage(botToken, chatId, messageId);
  }

  // Offer an optional note via force_reply. The reply (when it arrives)
  // is correlated back to this mood entry through TelegramPromptContext.
  const notePrompt = await sendTelegramMessage(
    botToken,
    chatId,
    t("telegram.moodNotePrompt"),
    {
      replyMarkup: {
        force_reply: true,
        input_field_placeholder: t("telegram.buttonMoodNote"),
      },
    },
  );
  if (notePrompt.ok && notePrompt.messageId) {
    try {
      await prisma.telegramPromptContext.create({
        data: {
          userId: user.id,
          chatId,
          promptMsgId: notePrompt.messageId,
          kind: "mood_note",
          refId: moodResult.moodEntryId,
          // Force-reply context lifespan: the same ~30-min window as the
          // deletion sweep. A reply after this is treated as expired.
          expiresAt: new Date(Date.now() + 30 * 60 * 1000),
        },
      });
    } catch {
      // Best-effort — without the context row the note simply can't bind.
    }
    // The note prompt itself self-cleans on the ~30-min sweep whether or
    // not the user replies.
    await scheduleTelegramAutoDelete(user.id, chatId, [notePrompt.messageId]);
  }
}
