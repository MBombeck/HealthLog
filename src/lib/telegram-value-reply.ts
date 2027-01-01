/**
 * A typed answer to the bot's question for a check-up's value.
 *
 * The question stays open until a value is stored or it expires. An answer
 * that is no number, or out of range, gets a hint, and the hint is a question
 * of its own: a reply to either message is read the same way. The rows of one
 * question share their reminder and their `expiresAt`, which the hint copies,
 * and the stored reading is keyed on those two, so a second answer or a
 * redelivered one cannot store a second reading.
 */
import { prisma } from "@/lib/db";
import {
  isTelegramCapturableType,
  logTelegramMeasurement,
  telegramValueUnit,
} from "@/lib/measurements/create-from-telegram";
import type { UnitPreferences } from "@/lib/measurements/display-transform";
import { sendTelegramMessage } from "@/lib/telegram";
import { scheduleTelegramAutoDelete } from "@/lib/telegram-cleanup";

export async function answerValueReply(input: {
  user: { id: string; units: UnitPreferences; timezone: string | null };
  botToken: string;
  chatId: string;
  text: string;
  /** The person's message, cleaned up with the bot's own. */
  messageId: number | undefined;
  question: { refId: string; expiresAt: Date };
  t: (key: string) => string;
}): Promise<void> {
  const { user, botToken, chatId, question, t } = input;
  const rows = { userId: user.id, chatId, kind: "measure_value", ...question };

  const cleanUp = (...ids: Array<number | null | undefined>) =>
    scheduleTelegramAutoDelete(
      user.id,
      chatId,
      ids.filter((id): id is number => id != null),
    );
  /** Say how it ended and close the question, whichever message was answered. */
  const close = async (key: string) => {
    const asked = await prisma.telegramPromptContext.findMany({
      where: rows,
      select: { promptMsgId: true },
    });
    await prisma.telegramPromptContext.deleteMany({ where: rows });
    const said = await sendTelegramMessage(botToken, chatId, t(key));
    await cleanUp(
      input.messageId,
      ...asked.map((row) => row.promptMsgId),
      said.messageId,
    );
  };

  if (question.expiresAt.getTime() < Date.now()) {
    return close("telegram.measureValueExpired");
  }
  // The reminder names the metric; the account is the one the chat is linked
  // to, never one from the payload.
  const reminder = await prisma.measurementReminder.findFirst({
    where: { id: question.refId, userId: user.id, deletedAt: null },
    select: { measurementType: true },
  });
  const type = reminder?.measurementType;
  if (!isTelegramCapturableType(type)) {
    return close("telegram.measurementNotFound");
  }
  const { status } = await logTelegramMeasurement({
    userId: user.id,
    type,
    rawText: input.text,
    unit: telegramValueUnit(type, user.units, t),
    units: user.units,
    tz: user.timezone,
    externalId: `telegram:measure:${chatId}:${question.refId}:${question.expiresAt.getTime()}`,
  });
  // Closed after the write: a write that failed leaves the question open.
  if (status === "ok") return close("telegram.measureValueSaved");

  const hint = await sendTelegramMessage(
    botToken,
    chatId,
    t(
      status === "out_of_range"
        ? "telegram.measureValueOutOfRange"
        : "telegram.measureValueInvalid",
    ),
    {
      replyMarkup: {
        force_reply: true,
        input_field_placeholder: t("telegram.buttonMeasureValue"),
      },
    },
  );
  if (hint.ok && hint.messageId) {
    try {
      await prisma.telegramPromptContext.create({
        data: { ...rows, promptMsgId: hint.messageId },
      });
    } catch {
      // Best effort: the first question still takes the answer.
    }
  }
  await cleanUp(input.messageId, hint.messageId);
}
