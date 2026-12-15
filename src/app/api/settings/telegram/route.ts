import { prisma } from "@/lib/db";
import {
  apiError,
  apiSuccess,
  apiValidationError,
  safeJson,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { decrypt, encrypt } from "@/lib/crypto";
import { deleteTelegramWebhook } from "@/lib/telegram";
import {
  registerTelegramWebhook,
  telegramWebhookState,
  webhookUnreachableAtFor,
  type TelegramWebhookState,
} from "@/lib/telegram-webhook-state";
import { telegramSettingsSchema } from "@/lib/validations/telegram";
import { notificationChannelEnabledSchema } from "@/lib/validations/notifications";
import { NextRequest } from "next/server";
import { z } from "zod/v4";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { isChannelGloballyEnabled } from "@/lib/app-settings";
import { annotate } from "@/lib/logging/context";

/**
 * Refusal for an enable attempt on a channel the operator switched off
 * instance-wide (`AppSettings.telegramGlobal`). A toggle that appeared to
 * work and then delivered nothing is worse than a refusal that says why.
 */
const TELEGRAM_GLOBALLY_DISABLED =
  "Telegram is disabled on this instance by the operator";

/**
 * Get Telegram notification settings for the current user.
 * Never returns the bot token in plaintext.
 */
export const GET = apiHandler(async () => {
  const { user } = await requireAuth();

  const [dbUser, channel] = await Promise.all([
    prisma.user.findUnique({
      where: { id: user.id },
      select: {
        telegramBotToken: true,
        telegramChatId: true,
        telegramEnabled: true,
      },
    }),
    prisma.notificationChannel.findUnique({
      where: { userId_type: { userId: user.id, type: "TELEGRAM" } },
      select: { webhookUnreachableAt: true },
    }),
  ]);

  annotate({ action: { name: "settings.telegram.get" } });

  const enabled = dbUser?.telegramEnabled ?? false;
  return apiSuccess({
    enabled,
    // Null while the channel is off. Every enable writes the channel row, so
    // a missing row is an account switched on before rows existed, which
    // could only switch on with a registered webhook.
    webhook: enabled
      ? telegramWebhookState(channel ?? { webhookUnreachableAt: null })
      : null,
    hasBotToken: !!dbUser?.telegramBotToken,
    chatId: dbUser?.telegramChatId ?? null,
  });
});

/**
 * Register the webhook for an enable. A token Telegram refuses is the one
 * failure that keeps the channel off: it would fail every send as well. An
 * address Telegram cannot reach switches the channel on as send only.
 */
async function webhookForEnable(
  botToken: string,
): Promise<TelegramWebhookState | Response> {
  const state = await registerTelegramWebhook(botToken);
  if (state !== "token_rejected") return state;
  return apiError("Telegram refused the bot token", 422, {
    errorCode: "telegram.credentials.invalid",
  });
}

/**
 * The channel row behind a switch-only save. An account set up before the row
 * existed gets it on enable, so the send-only mark has a row to live on.
 */
async function writeToggleChannelRow(
  userId: string,
  enabled: boolean,
  webhook: TelegramWebhookState,
  credentials: { botToken: string | null; chatId: string | null },
): Promise<void> {
  const webhookUnreachableAt = webhookUnreachableAtFor(webhook);
  const { botToken, chatId } = credentials;
  if (!enabled || !botToken || !chatId) {
    await prisma.notificationChannel.updateMany({
      where: { userId, type: "TELEGRAM" },
      data: { enabled, webhookUnreachableAt },
    });
    return;
  }
  const config = encrypt(JSON.stringify({ botToken, chatId }));
  await prisma.notificationChannel.upsert({
    where: { userId_type: { userId, type: "TELEGRAM" } },
    create: { userId, type: "TELEGRAM", enabled, config, webhookUnreachableAt },
    update: { enabled, webhookUnreachableAt },
  });
}

/**
 * Update Telegram notification settings.
 */
export const PUT = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();

  const current = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      telegramBotToken: true,
      telegramChatId: true,
      telegramEnabled: true,
    },
  });
  if (!current) {
    return apiError("User not found", 404, {
      errorCode: "telegram.user.notFound",
    });
  }

  const { data: body, error: jsonError } = await safeJson(request, {
    maxBytes: 64 * 1024,
  });

  if (jsonError) return jsonError;

  const enabledOnly = notificationChannelEnabledSchema.safeParse(body);
  if (enabledOnly.success) {
    const { enabled } = enabledOnly.data;
    if (enabled && !(await isChannelGloballyEnabled("TELEGRAM"))) {
      annotate({
        action: { name: "settings.telegram.update" },
        meta: { refused: "globally_disabled" },
      });
      return apiError(TELEGRAM_GLOBALLY_DISABLED, 403, {
        errorCode: "telegram.disabledByOperator",
      });
    }

    if (enabled && (!current.telegramBotToken || !current.telegramChatId)) {
      return apiError(
        "Bot token and chat ID are required when Telegram is enabled",
        422,
        { errorCode: "telegram.credentials.missing" },
      );
    }

    const currentTokenPlain = current.telegramBotToken
      ? decrypt(current.telegramBotToken)
      : null;
    let webhook: TelegramWebhookState = "active";
    if (enabled && currentTokenPlain) {
      const outcome = await webhookForEnable(currentTokenPlain);
      if (outcome instanceof Response) return outcome;
      webhook = outcome;
    }

    await prisma.user.update({
      where: { id: user.id },
      data: { telegramEnabled: enabled },
    });
    await writeToggleChannelRow(user.id, enabled, webhook, {
      botToken: currentTokenPlain,
      chatId: current.telegramChatId,
    });

    if (!enabled && currentTokenPlain) {
      await deleteTelegramWebhook(currentTokenPlain).catch(() => {});
    }

    annotate({
      action: { name: "settings.telegram.update" },
      meta: { enabled, webhook },
    });
    return apiSuccess({ updated: true });
  }

  const result = z.safeParse(telegramSettingsSchema, body);
  if (!result.success) {
    return apiValidationError(
      "Invalid input",
      sanitiseZodIssues(result.error.issues),
      422,
      { errorCode: "telegram.settings.invalid" },
    );
  }

  const { botToken, chatId, enabled } = result.data;
  const trimmedToken = botToken?.trim();
  const trimmedChatId = chatId?.trim();

  const hasTokenAfter =
    botToken !== undefined ? !!trimmedToken : !!current.telegramBotToken;
  const hasChatIdAfter =
    chatId !== undefined ? !!trimmedChatId : !!current.telegramChatId;

  if (enabled && !(await isChannelGloballyEnabled("TELEGRAM"))) {
    annotate({
      action: { name: "settings.telegram.update" },
      meta: { refused: "globally_disabled" },
    });
    return apiError(TELEGRAM_GLOBALLY_DISABLED, 403, {
      errorCode: "telegram.disabledByOperator",
    });
  }

  if (enabled && (!hasTokenAfter || !hasChatIdAfter)) {
    return apiError(
      "Bot token and chat ID are required when Telegram is enabled",
      422,
      { errorCode: "telegram.credentials.missing" },
    );
  }

  const currentTokenPlain = current.telegramBotToken
    ? decrypt(current.telegramBotToken)
    : null;
  const tokenForWebhook = trimmedToken || currentTokenPlain;

  let webhook: TelegramWebhookState = "active";
  if (enabled && tokenForWebhook) {
    const outcome = await webhookForEnable(tokenForWebhook);
    if (outcome instanceof Response) return outcome;
    webhook = outcome;
  }
  const webhookUnreachableAt = webhookUnreachableAtFor(webhook);

  const data: Record<string, unknown> = { telegramEnabled: enabled };

  if (botToken !== undefined) {
    data.telegramBotToken = trimmedToken ? encrypt(trimmedToken) : null;
  }

  if (chatId !== undefined) {
    data.telegramChatId = trimmedChatId || null;
  }

  await prisma.user.update({
    where: { id: user.id },
    data,
  });

  // Sync to NotificationChannel so the dispatcher can find Telegram
  const finalToken = trimmedToken ? trimmedToken : currentTokenPlain;
  const finalChatId = trimmedChatId ?? current.telegramChatId;

  if (finalToken && finalChatId) {
    const channelConfig = encrypt(
      JSON.stringify({ botToken: finalToken, chatId: finalChatId }),
    );
    await prisma.notificationChannel.upsert({
      where: {
        userId_type: {
          userId: user.id,
          type: "TELEGRAM",
        },
      },
      create: {
        userId: user.id,
        type: "TELEGRAM",
        enabled,
        config: channelConfig,
        webhookUnreachableAt,
      },
      update: {
        enabled,
        config: channelConfig,
        webhookUnreachableAt,
      },
    });
  } else if (!enabled) {
    // Remove the channel record if disabled and no credentials
    await prisma.notificationChannel.deleteMany({
      where: {
        userId: user.id,
        type: "TELEGRAM",
      },
    });
  }

  if (!enabled && tokenForWebhook) {
    await deleteTelegramWebhook(tokenForWebhook).catch(() => {});
  }

  annotate({
    action: { name: "settings.telegram.update" },
    meta: { enabled, webhook },
  });

  return apiSuccess({ updated: true });
});
