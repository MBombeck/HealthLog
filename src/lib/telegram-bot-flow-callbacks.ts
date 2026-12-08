/**
 * The bot's own flows, answered from an inline keyboard: add-a-dose, mood
 * logging, and measurement reminders. Each returns whether it answered the
 * callback; `handleCallback` dispatches on the `data` prefix and falls back to
 * the unknown-action toast when none of them claims it.
 *
 * The chat, the account and the translator arrive already resolved: the caller
 * authenticated the update, found the linked user and decrypted the bot token.
 */
import { prisma } from "@/lib/db";
import type { Locale } from "@/lib/i18n/config";
import type { getServerTranslator } from "@/lib/i18n/server-translator";
import { isTelegramCapturableType } from "@/lib/measurements/create-from-telegram";
import {
  SATISFIABLE_REMINDER_SELECT,
  satisfyReminder,
} from "@/lib/measurement-reminders/satisfy";
import {
  logTelegramMood,
  attachTelegramMoodNote,
} from "@/lib/mood/create-from-telegram";
import { scheduleTelegramAutoDelete } from "@/lib/telegram-cleanup";
import {
  answerTelegramCallbackQuery,
  deleteMessage,
  sendTelegramMessage,
} from "@/lib/telegram";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import { wallClockInTz } from "@/lib/tz/wall-clock";
import { envValue } from "@/lib/env";

export interface BotFlowCallbackContext {
  data: string;
  callbackId: string;
  botToken: string;
  chatId: string;
  messageId: number | undefined;
  userId: string;
  timezone: string | null;
  locale: Locale;
  t: ReturnType<typeof getServerTranslator>["t"];
}

export async function handleAddCallback(
  ctx: BotFlowCallbackContext,
): Promise<boolean> {
  const {
    data,
    callbackId,
    botToken,
    chatId,
    messageId,
    userId,
    timezone,
    locale,
    t,
  } = ctx;
  if (data.startsWith("add:")) {
    // Format: "add:{medicationId}" or "add:{medicationId}:umid:{userMsgId}"
    const withoutPrefix = data.slice("add:".length);
    const umidIdx = withoutPrefix.indexOf(":umid:");
    const medicationId =
      umidIdx >= 0 ? withoutPrefix.slice(0, umidIdx) : withoutPrefix.trim();
    if (!medicationId) {
      await answerTelegramCallbackQuery(
        botToken,
        callbackId,
        t("telegram.errorInvalidAction"),
      );
      return true;
    }

    const msgId = messageId ?? "na";
    const idempotencyKey =
      `telegram:add:${chatId}:${msgId}:${medicationId}`.slice(0, 128);

    const result = await markMedicationTaken(
      userId,
      medicationId,
      idempotencyKey,
      locale,
      timezone,
    );
    await answerTelegramCallbackQuery(botToken, callbackId, result.message);
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
    // Also delete the user's /add command message if encoded
    const userMsgMatch = data.match(/:umid:(\d+)$/);
    if (userMsgMatch) {
      const userMsgId = parseInt(userMsgMatch[1], 10);
      if (Number.isFinite(userMsgId)) {
        await deleteMessage(botToken, chatId, userMsgId).catch(() => {});
      }
    }
  } else if (data.startsWith("cancel_add")) {
    // Delete the bot's selection message
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
    // Delete the user's original /add command message if encoded
    const userMsgMatch = data.match(/:umid:(\d+)$/);
    if (userMsgMatch) {
      const userMsgId = parseInt(userMsgMatch[1], 10);
      if (Number.isFinite(userMsgId)) {
        await deleteMessage(botToken, chatId, userMsgId).catch(() => {});
      }
    }
    await answerTelegramCallbackQuery(
      botToken,
      callbackId,
      t("telegram.cancelled"),
    );
  }
  return true;
}

export async function handleMoodCallback(
  ctx: BotFlowCallbackContext,
): Promise<boolean> {
  const {
    data,
    callbackId,
    botToken,
    chatId,
    messageId,
    userId,
    timezone,
    locale,
    t,
  } = ctx;
  if (data.startsWith("mood:")) {
    // v1.19.0 — log a mood entry 1–5 from a MOOD_REMINDER prompt tap.
    // The score is the ONLY accepted value; the userId is resolved from
    // the linked chat above, never from the payload. Confirmation is a
    // calm callback toast — no chat echo (restraint).
    const score = parseInt(data.slice("mood:".length).trim(), 10);
    if (!Number.isInteger(score) || score < 1 || score > 5) {
      await answerTelegramCallbackQuery(
        botToken,
        callbackId,
        t("telegram.errorInvalidAction"),
      );
      return true;
    }

    const msgId = messageId ?? "na";
    // Stable per-tap dedup id (Telegram redelivers non-200 updates). The
    // mood-create helper upserts on `(userId, source, externalId)`.
    const externalId = `telegram:mood:${chatId}:${msgId}:${score}`.slice(
      0,
      120,
    );

    const moodResult = await logTelegramMood({
      userId: userId,
      score,
      tz: timezone,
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
            userId: userId,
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
      await scheduleTelegramAutoDelete(userId, chatId, [notePrompt.messageId]);
    }
  } else if (data.startsWith("mood_later")) {
    // v1.19.0 — restrained "remind me later" for the mood nudge. Clears
    // today's dispatch ledger so the next cron tick (inside the user's
    // reminder-hour window) re-fires the prompt, mirroring how the
    // medication snooze lets the tick re-remind. The prompt is deleted now.
    const tz = timezone || DEFAULT_TIMEZONE;
    const parts = wallClockInTz(new Date(), tz);
    const localDate = `${parts.year.toString().padStart(4, "0")}-${parts.month
      .toString()
      .padStart(2, "0")}-${parts.day.toString().padStart(2, "0")}`;
    try {
      await prisma.moodReminderDispatch.deleteMany({
        where: { userId: userId, date: localDate },
      });
    } catch {
      // Best-effort — a failure just means the day's nudge isn't re-armed.
    }
    await answerTelegramCallbackQuery(
      botToken,
      callbackId,
      t("telegram.remindLater", { duration: t("telegram.snoozeOneHour") }),
    );
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
  }
  return true;
}

export async function handleMeasureCallback(
  ctx: BotFlowCallbackContext,
): Promise<boolean> {
  const {
    data,
    callbackId,
    botToken,
    chatId,
    messageId,
    userId,
    timezone,
    locale,
    t,
  } = ctx;
  if (data.startsWith("measure_done:")) {
    // v1.19.0 — mark a Vorsorge/measurement reminder done; satisfy the
    // cadence via the shared primitive.
    const reminderId = data.slice("measure_done:".length).trim();
    // An appointment reminder is not addressable here, the same refusal the
    // by-id HTTP family makes: it belongs to a visit, is managed through the
    // visit routes, and sits in a different sharing domain. The lookup answers
    // "not found" rather than acting on it — satisfying one would mark an
    // appointment attended from a chat button, and postponing one would move a
    // date the visit record still believes it owns.
    const reminder = await prisma.measurementReminder.findFirst({
      where: {
        id: reminderId,
        userId: userId,
        deletedAt: null,
        origin: { not: "ENCOUNTER" },
      },
      select: {
        ...SATISFIABLE_REMINDER_SELECT,
        // v1.19.2 — the target metric; drives the optional numeric capture.
        measurementType: true,
      },
    });
    if (!reminder) {
      await answerTelegramCallbackQuery(
        botToken,
        callbackId,
        t("telegram.measurementNotFound"),
      );
      return true;
    }
    const tz = timezone || DEFAULT_TIMEZONE;
    await satisfyReminder(prisma, reminder, tz, new Date(), "telegram");
    await answerTelegramCallbackQuery(
      botToken,
      callbackId,
      t("telegram.measurementDone"),
    );
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }

    // v1.19.2 — optional numeric value capture. When the reminder names a
    // single-value metric (BP and free-text Vorsorge are excluded), offer a
    // force-reply prompt; a numeric reply is captured as a Measurement
    // (source=TELEGRAM) in `handleTextMessage`. The reply binds to THIS
    // reminder + user through a TelegramPromptContext keyed on the prompt
    // message id, the SAME strict chat/message binding the mood-note path
    // uses — the userId is never read from the inbound payload. Optional and
    // self-cleaning: ignoring the prompt leaves the cadence already
    // satisfied, and the prompt is swept on the ~30-min auto-delete.
    if (isTelegramCapturableType(reminder.measurementType)) {
      const valuePrompt = await sendTelegramMessage(
        botToken,
        chatId,
        t("telegram.measureValuePrompt"),
        {
          replyMarkup: {
            force_reply: true,
            input_field_placeholder: t("telegram.buttonMeasureValue"),
          },
        },
      );
      if (valuePrompt.ok && valuePrompt.messageId) {
        try {
          await prisma.telegramPromptContext.create({
            data: {
              userId: userId,
              chatId,
              promptMsgId: valuePrompt.messageId,
              kind: "measure_value",
              refId: reminder.id,
              // Same ~30-min window as the deletion sweep; a later reply is
              // treated as expired.
              expiresAt: new Date(Date.now() + 30 * 60 * 1000),
            },
          });
        } catch {
          // Best-effort — without the context row the value simply can't bind.
        }
        await scheduleTelegramAutoDelete(userId, chatId, [
          valuePrompt.messageId,
        ]);
      }
    }
  } else if (data.startsWith("measure_later:")) {
    // v1.19.0 — postpone a measurement reminder by N minutes (one-shot
    // nudge). Pushes `nextDueAt` forward; the cron re-fires once due AND in
    // the user's notify-hour window. Mirrors the medication snooze.
    const parts = data.split(":");
    const reminderId = parts[1];
    const minutes = parseInt(parts[2] ?? "180", 10);
    if (!reminderId || !Number.isFinite(minutes)) {
      await answerTelegramCallbackQuery(
        botToken,
        callbackId,
        t("telegram.errorInvalidAction"),
      );
      return true;
    }
    // An appointment reminder is not addressable here, the same refusal the
    // by-id HTTP family makes: it belongs to a visit, is managed through the
    // visit routes, and sits in a different sharing domain. The lookup answers
    // "not found" rather than acting on it — satisfying one would mark an
    // appointment attended from a chat button, and postponing one would move a
    // date the visit record still believes it owns.
    const reminder = await prisma.measurementReminder.findFirst({
      where: {
        id: reminderId,
        userId: userId,
        deletedAt: null,
        origin: { not: "ENCOUNTER" },
      },
      select: { id: true },
    });
    if (!reminder) {
      await answerTelegramCallbackQuery(
        botToken,
        callbackId,
        t("telegram.measurementNotFound"),
      );
      return true;
    }
    await prisma.measurementReminder.update({
      where: { id: reminder.id },
      data: { nextDueAt: new Date(Date.now() + minutes * 60000) },
    });
    const duration =
      minutes <= 60
        ? t("telegram.snoozeOneHour")
        : t("telegram.snoozeThreeHours");
    await answerTelegramCallbackQuery(
      botToken,
      callbackId,
      t("telegram.remindLater", { duration }),
    );
    if (messageId) {
      await deleteMessage(botToken, chatId, messageId);
    }
  }
  return true;
}
