/**
 * Minimal Telegram Bot API client for sending messages.
 * Uses the HTTP API directly — no library needed.
 */
import { getEvent } from "@/lib/logging/context";
import { safeFetch } from "@/lib/safe-fetch";

interface TelegramResponse {
  ok: boolean;
  result?: unknown;
  error_code?: number;
  description?: string;
}

/** A callback button, or a button that opens a URL (`https` only). */
type TelegramInlineKeyboardButton =
  { text: string; callback_data: string } | { text: string; url: string };

interface TelegramReplyMarkup {
  inline_keyboard: TelegramInlineKeyboardButton[][];
}

/**
 * v1.19.0 — force-reply markup. Opens the user's reply box pre-targeted at
 * the bot's message; the reply then arrives as a normal `message` whose
 * `reply_to_message` points back at this prompt (the linkage the mood-note
 * flow uses). `input_field_placeholder` is bounded 1–64 chars by the API.
 */
interface TelegramForceReply {
  force_reply: true;
  input_field_placeholder?: string;
}

interface SendMessageOptions {
  parseMode?: "HTML" | "MarkdownV2";
  replyMarkup?: TelegramReplyMarkup | TelegramForceReply;
}

async function telegramApiRequest(
  botToken: string,
  method: string,
  payload: Record<string, unknown>,
): Promise<TelegramResponse> {
  const start = performance.now();
  try {
    const res = await safeFetch(
      `https://api.telegram.org/bot${botToken}/${method}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      { timeoutMs: 10_000 },
    );
    const data = (await res.json()) as TelegramResponse;
    getEvent()?.addExternalCall({
      service: "telegram",
      method,
      duration_ms: Math.round(performance.now() - start),
      status: res.status,
      error: data.ok ? undefined : data.description,
    });
    return data;
  } catch (err) {
    getEvent()?.addExternalCall({
      service: "telegram",
      method,
      duration_ms: Math.round(performance.now() - start),
      error: err instanceof Error ? err.message : "request_failed",
    });
    return { ok: false, description: "request_failed" };
  }
}

export interface SendMessageResult {
  ok: boolean;
  messageId?: number;
  /**
   * Bot-API `description` field on failure. Surfaced so the dispatcher
   * (v1.4.15) can classify "chat not found" / "blocked by the
   * user" as hard rejects vs a generic 5xx as a soft reject.
   */
  errorDescription?: string;
}

/**
 * Send a text message via the Telegram Bot API.
 * Returns { ok, messageId } on success, { ok: false, errorDescription } on
 * failure (never throws).
 */
export async function sendTelegramMessage(
  botToken: string,
  chatId: string,
  text: string,
  options: SendMessageOptions = {},
): Promise<SendMessageResult> {
  const json = await telegramApiRequest(botToken, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: options.parseMode ?? "HTML",
    ...(options.replyMarkup ? { reply_markup: options.replyMarkup } : {}),
  });
  if (!json.ok) {
    getEvent()?.addWarning(
      `[telegram] sendMessage failed: ${json.description}`,
    );
    return { ok: false, errorDescription: json.description };
  }
  const messageId = (json.result as { message_id?: number })?.message_id;
  return { ok: true, messageId };
}

export async function answerTelegramCallbackQuery(
  botToken: string,
  callbackQueryId: string,
  text?: string,
): Promise<boolean> {
  const json = await telegramApiRequest(botToken, "answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    ...(text ? { text, show_alert: false } : {}),
  });
  if (!json.ok) {
    getEvent()?.addWarning(
      `[telegram] answerCallbackQuery failed: ${json.description}`,
    );
  }
  return json.ok;
}

/**
 * Why Telegram refused a webhook, as a closed set of `apiErrors` codes: the
 * send-only reason the admin status and the support report name, except an
 * invalid token, which refuses the switch. Telegram's `description` is free
 * text in varying case and wording; it stays in the wide event.
 * Checked in order, so a token refusal wins over anything its text mentions.
 */
const WEBHOOK_REFUSAL_REASONS = [
  ["telegram.webhook.invalidToken", /^\s*(unauthori[sz]ed|not found)\b/i],
  [
    "telegram.webhook.portNotAllowed",
    /\bonly on ports?\b|\bports? (is )?not (allowed|supported)\b/i,
  ],
  [
    "telegram.webhook.privateAddress",
    /\breserved\b|\bprivate (ip|address|network)\b/i,
  ],
  [
    "telegram.webhook.hostUnresolved",
    /resolve host|name or service not known|no address associated|nxdomain|unknown host|host not found/i,
  ],
  ["telegram.webhook.tls", /\bssl\b|\btls\b|certificate|handshake/i],
] as const;

/** Anything Telegram says that none of the patterns name. */
const WEBHOOK_REFUSED_REASON = "telegram.webhook.registrationFailed";

export type TelegramWebhookRefusal =
  (typeof WEBHOOK_REFUSAL_REASONS)[number][0] | typeof WEBHOOK_REFUSED_REASON;

function classifyWebhookRefusal(
  description: string | undefined,
  errorCode?: number,
): TelegramWebhookRefusal {
  if (errorCode === 401 || errorCode === 404) {
    return "telegram.webhook.invalidToken";
  }
  const text = description ?? "";
  for (const [code, pattern] of WEBHOOK_REFUSAL_REASONS) {
    if (pattern.test(text)) return code;
  }
  return WEBHOOK_REFUSED_REASON;
}

/** The update types the webhook handles; Telegram keeps an older list otherwise. */
const WEBHOOK_UPDATES = ["message", "callback_query"] as const;

export async function setTelegramWebhook(
  botToken: string,
  webhookUrl: string,
  secretToken: string,
  { dropPending = false }: { dropPending?: boolean } = {},
): Promise<
  { ok: true } | { ok: false; reason: TelegramWebhookRefusal | null }
> {
  const json = await telegramApiRequest(botToken, "setWebhook", {
    url: webhookUrl,
    secret_token: secretToken,
    allowed_updates: WEBHOOK_UPDATES,
    drop_pending_updates: dropPending,
  });
  if (!json.ok) {
    getEvent()?.addWarning(`[telegram] setWebhook failed: ${json.description}`);
    // No error code: Telegram did not answer (a timeout, a dropped
    // connection, a proxy's page). 429 and 5xx: it did not look. Neither says
    // anything about the address.
    const code = json.error_code;
    if (code === undefined || code === 429 || code >= 500) {
      return { ok: false, reason: null };
    }
    return {
      ok: false,
      reason: classifyWebhookRefusal(json.description, json.error_code),
    };
  }
  return { ok: true };
}

/** The fields of Telegram's `WebhookInfo` this server reads. */
export interface TelegramWebhookInfo {
  url: string;
  pending_update_count: number;
  /** Unix seconds of the last failed delivery. */
  last_error_date?: number;
  last_error_message?: string;
}

/** The webhook as Telegram holds it, or null when it did not say. */
export async function getTelegramWebhookInfo(
  botToken: string,
): Promise<TelegramWebhookInfo | null> {
  const json = await telegramApiRequest(botToken, "getWebhookInfo", {});
  return json.ok ? (json.result as TelegramWebhookInfo) : null;
}

export async function deleteMessage(
  botToken: string,
  chatId: string,
  messageId: number,
): Promise<boolean> {
  const json = await telegramApiRequest(botToken, "deleteMessage", {
    chat_id: chatId,
    message_id: messageId,
  });
  if (!json.ok) {
    getEvent()?.addWarning(
      `[telegram] deleteMessage failed: ${json.description}`,
    );
  }
  return json.ok;
}

export async function deleteTelegramWebhook(
  botToken: string,
): Promise<boolean> {
  const json = await telegramApiRequest(botToken, "deleteWebhook", {
    drop_pending_updates: false,
  });
  if (!json.ok) {
    getEvent()?.addWarning(
      `[telegram] deleteWebhook failed: ${json.description}`,
    );
    return false;
  }
  return true;
}

/**
 * Whether Telegram refuses this bot token outright: 401 for a token it does
 * not know, 404 for one that is not shaped like a token. Any other answer,
 * a network failure included, is not a verdict on the token.
 */
export async function isTelegramBotTokenRejected(
  botToken: string,
): Promise<boolean> {
  const json = await telegramApiRequest(botToken, "getMe", {});
  return !json.ok && (json.error_code === 401 || json.error_code === 404);
}
