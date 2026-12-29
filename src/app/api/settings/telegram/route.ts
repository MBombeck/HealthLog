import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import {
  apiError,
  apiSuccess,
  apiValidationError,
  safeJson,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { decrypt, encrypt } from "@/lib/crypto";
import {
  registerTelegramWebhook,
  releaseTelegramWebhook,
  telegramWebhookState,
  webhookColumnsFor,
  type TelegramWebhookOutcome,
} from "@/lib/telegram-webhook-state";
import { telegramSettingsSchema } from "@/lib/validations/telegram";
import { CLEARED_CHANNEL_FAILURES } from "@/lib/notifications/channel-state";
import { notificationChannelEnabledSchema } from "@/lib/validations/notifications";
import { NextRequest } from "next/server";
import { z } from "zod/v4";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { isChannelGloballyEnabled } from "@/lib/app-settings";
import { assertStillActing } from "@/lib/sharing/guardian-minted";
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
      select: { enabled: true, webhookUnreachableAt: true },
    }),
  ]);

  annotate({ action: { name: "settings.telegram.get" } });

  // The channel row says whether Telegram delivers: it is what the dispatcher
  // reads and what an automatic switch-off writes. The account's own flag only
  // answers for an account whose row does not exist yet.
  const enabled = channel?.enabled ?? dbUser?.telegramEnabled ?? false;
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
): Promise<TelegramWebhookOutcome | Response> {
  const outcome = await registerTelegramWebhook(botToken);
  if (outcome.state !== "token_rejected") return outcome;
  return apiError("Telegram refused the bot token", 422, {
    errorCode: "telegram.webhook.invalidToken",
  });
}

/**
 * The channel row behind a switch-only save. An account set up before the row
 * existed gets it on enable, so the send-only mark has a row to live on.
 */
async function writeToggleChannelRow(
  db: Prisma.TransactionClient,
  userId: string,
  enabled: boolean,
  columns: ReturnType<typeof webhookColumnsFor>,
  credentials: { botToken: string | null; chatId: string | null },
): Promise<void> {
  const { botToken, chatId } = credentials;
  if (!enabled || !botToken || !chatId) {
    await db.notificationChannel.updateMany({
      where: { userId, type: "TELEGRAM" },
      data: { enabled, ...columns },
    });
    return;
  }
  const config = encrypt(JSON.stringify({ botToken, chatId }));
  await db.notificationChannel.upsert({
    where: { userId_type: { userId, type: "TELEGRAM" } },
    create: { userId, type: "TELEGRAM", enabled, config, ...columns },
    update: { enabled, ...CLEARED_CHANNEL_FAILURES, ...columns },
  });
}

/**
 * Update Telegram notification settings.
 */
export const PUT = apiHandler(async (request: NextRequest) => {
  const auth = await requireAuth();
  const { user } = auth;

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
    let webhook: TelegramWebhookOutcome = { state: "active" };
    if (enabled && currentTokenPlain) {
      const outcome = await webhookForEnable(currentTokenPlain);
      if (outcome instanceof Response) return outcome;
      webhook = outcome;
    }

    // One transaction: a switch without its channel row would let the
    // dispatcher create the row unmarked.
    const columns = webhookColumnsFor(webhook, {
      keepsRunning: current.telegramEnabled,
    });
    await assertStillActing(auth);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { telegramEnabled: enabled },
      });
      await writeToggleChannelRow(tx, user.id, enabled, columns, {
        botToken: currentTokenPlain,
        chatId: current.telegramChatId,
      });
    });

    if (!enabled && currentTokenPlain) {
      await releaseTelegramWebhook(currentTokenPlain).catch(() => {});
    }

    annotate({
      action: { name: "settings.telegram.update" },
      meta: { enabled, webhook: webhook.state },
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

  let webhook: TelegramWebhookOutcome = { state: "active" };
  if (enabled && tokenForWebhook) {
    const outcome = await webhookForEnable(tokenForWebhook);
    if (outcome instanceof Response) return outcome;
    webhook = outcome;
  }
  const columns = webhookColumnsFor(webhook, {
    keepsRunning:
      current.telegramEnabled &&
      (botToken === undefined || trimmedToken === currentTokenPlain),
  });

  const data: Record<string, unknown> = { telegramEnabled: enabled };

  if (botToken !== undefined) {
    data.telegramBotToken = trimmedToken ? encrypt(trimmedToken) : null;
  }

  if (chatId !== undefined) {
    data.telegramChatId = trimmedChatId || null;
  }

  // Sync to NotificationChannel so the dispatcher can find Telegram, in the
  // same transaction as the account's switch.
  const finalToken = trimmedToken ? trimmedToken : currentTokenPlain;
  const finalChatId = trimmedChatId ?? current.telegramChatId;

  await assertStillActing(auth);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: user.id }, data });
    if (finalToken && finalChatId) {
      const config = encrypt(
        JSON.stringify({ botToken: finalToken, chatId: finalChatId }),
      );
      await tx.notificationChannel.upsert({
        where: { userId_type: { userId: user.id, type: "TELEGRAM" } },
        create: {
          userId: user.id,
          type: "TELEGRAM",
          enabled,
          config,
          ...columns,
        },
        update: {
          enabled,
          config,
          ...(enabled ? CLEARED_CHANNEL_FAILURES : {}),
          ...columns,
        },
      });
    } else if (!enabled) {
      // Remove the channel record if disabled and no credentials
      await tx.notificationChannel.deleteMany({
        where: { userId: user.id, type: "TELEGRAM" },
      });
    }
  });

  if (!enabled && tokenForWebhook) {
    await releaseTelegramWebhook(tokenForWebhook).catch(() => {});
  }

  annotate({
    action: { name: "settings.telegram.update" },
    meta: { enabled, webhook: webhook.state },
  });

  return apiSuccess({ updated: true });
});
