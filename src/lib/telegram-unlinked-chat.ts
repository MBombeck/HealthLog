/**
 * The answer to a button tapped in a chat no switched-on account is linked to:
 * Telegram was switched off, or the chat id changed, after the message went
 * out. There is no account and so no bot token to answer with; Telegram lets
 * the webhook's own response carry one Bot API call, which needs none. Without
 * an answer the button shows a progress bar until it times out.
 */
import { defaultLocale, locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

export function unlinkedChatReply(callback: {
  id: string;
  from?: { language_code?: string };
}) {
  const asked = callback.from?.language_code?.split("-")[0];
  const locale =
    (locales as readonly string[]).find(
      (known) => known.split("-")[0] === asked,
    ) ?? defaultLocale;
  return {
    method: "answerCallbackQuery",
    callback_query_id: callback.id,
    text: getServerTranslator(locale as Locale).t(
      "telegram.errorInvalidAction",
    ),
  };
}
