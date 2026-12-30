/**
 * The account an incoming Telegram update belongs to: the active, switched-on
 * one whose chat id is the chat's, never one the payload names.
 */
import { activeAccount } from "@/lib/account-deletion/active-account";
import { decrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { resolveUnitPreferences } from "@/lib/measurements/display-transform";

/**
 * The account linked to a chat and its bot token, or null. `sender` is the bot
 * that sent the message a button was tapped on. Every bot of the server
 * delivers under one secret, so a person with a bot of their own could send
 * somebody a button whose hidden action records in that person's account: a tap
 * counts only when the account's own bot, whose id opens its token, sent the
 * button. Telegram names no sender for a message it no longer holds.
 */
export async function linkedAccount(chatId: string, sender?: number | string) {
  const user = await prisma.user.findFirst({
    where: activeAccount({
      telegramEnabled: true,
      telegramChatId: chatId,
      telegramBotToken: { not: null },
    }),
    select: {
      id: true,
      telegramBotToken: true,
      locale: true,
      // Pulled into the select so the post-write dose-day refresh can
      // anchor the user's local day.
      timezone: true,
      // A number typed in the chat is in the unit the app shows this person.
      unitPreference: true,
      glucoseUnit: true,
    },
  });
  if (!user?.telegramBotToken) return null;
  const botToken = decrypt(user.telegramBotToken);
  if (sender !== undefined && String(sender) !== botToken.split(":")[0]) {
    return null;
  }
  return { user: { ...user, units: resolveUnitPreferences(user) }, botToken };
}
