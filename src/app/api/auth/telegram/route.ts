import { createHmac, timingSafeEqual } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod/v4";
import { prisma } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { apiError, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { apiHandler } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { checkRateLimit } from "@/lib/rate-limit";
import { finishLogin } from "@/lib/auth/login-response";

/**
 * Sign in from a Telegram Mini App.
 *
 * The Mini App is the same web app in Telegram's webview, so it starts life
 * logged out. Instead of asking for the password inside the messenger, the
 * page posts the `initData` Telegram hands the webview — a query string signed
 * with the bot's token — and this route mints the ordinary session cookie for
 * the account that bot chat is paired with. That pairing is the point: the
 * person tapping the menu button gets THEIR record, resolved through
 * `User.telegramChatId`, not a login screen.
 *
 * Validation follows the Bot API's Web App recipe:
 *   secret_key       = HMAC_SHA256(key="WebAppData", message=bot_token)
 *   data_check_string = every field except `hash` (and `signature`), sorted by
 *                       key, joined as `key=value` with "\n"
 *   hash             = HMAC_SHA256(key=secret_key, message=data_check_string)
 *
 * The bot token is per user (`User.telegramBotToken`, encrypted), and several
 * accounts may share one bot, so the hash is checked against every account
 * paired with that Telegram id — the one whose token signs the payload is the
 * one that gets the session.
 */

const MAX_AUTH_AGE_SECONDS = 24 * 60 * 60;

const bodySchema = z.object({
  initData: z.string().min(1).max(8192),
});

interface TelegramInitUser {
  id?: number | string;
  username?: string;
  first_name?: string;
}

function dataCheckString(params: URLSearchParams): string {
  const pairs: string[] = [];
  for (const [key, value] of params.entries()) {
    if (key === "hash" || key === "signature") continue;
    pairs.push(`${key}=${value}`);
  }
  return pairs.sort().join("\n");
}

function hashMatches(botToken: string, params: URLSearchParams): boolean {
  const received = params.get("hash");
  if (!received) return false;
  const secretKey = createHmac("sha256", "WebAppData")
    .update(botToken)
    .digest();
  const computed = createHmac("sha256", secretKey)
    .update(dataCheckString(params))
    .digest("hex");
  const a = Buffer.from(computed, "utf8");
  const b = Buffer.from(received, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export const POST = apiHandler(async (request: NextRequest) => {
  const ip = getClientIp(request) ?? "unknown";
  const rl = await checkRateLimit(
    `auth:telegram-webapp:${ip}`,
    30,
    60 * 60 * 1000,
  );
  if (!rl.allowed) {
    return apiError("Too many attempts", 429, {
      errorCode: "auth.telegram.rate_limited",
    });
  }

  const parsed = await parseJsonBody(request, bodySchema, {
    maxBytes: 16 * 1024,
    errorCode: "auth.telegram.init_data_invalid",
    message: "Invalid initData",
  });
  if (!parsed.ok) return parsed.error;

  const params = new URLSearchParams(parsed.data.initData);
  const authDate = Number(params.get("auth_date") ?? 0);
  if (!Number.isFinite(authDate) || authDate <= 0) {
    return apiError("Missing auth_date", 422, {
      errorCode: "auth.telegram.init_data_invalid",
    });
  }
  if (Date.now() / 1000 - authDate > MAX_AUTH_AGE_SECONDS) {
    return apiError("initData has expired", 401, {
      errorCode: "auth.telegram.init_data_stale",
    });
  }

  let telegramUser: TelegramInitUser;
  try {
    telegramUser = JSON.parse(params.get("user") ?? "{}") as TelegramInitUser;
  } catch {
    return apiError("Unreadable user payload", 422, {
      errorCode: "auth.telegram.init_data_invalid",
    });
  }
  if (telegramUser.id === undefined) {
    return apiError("No user in initData", 422, {
      errorCode: "auth.telegram.init_data_invalid",
    });
  }
  const chatId = String(telegramUser.id);

  const candidates = await prisma.user.findMany({
    where: {
      telegramChatId: chatId,
      telegramEnabled: true,
      telegramBotToken: { not: null },
      deletionRequestedAt: null,
    },
    select: {
      id: true,
      username: true,
      onboardingCompletedAt: true,
      deletionRequestedAt: true,
      deletionPurgeAt: true,
      telegramBotToken: true,
    },
  });

  const matched = candidates.find((candidate) => {
    if (!candidate.telegramBotToken) return false;
    try {
      return hashMatches(decrypt(candidate.telegramBotToken), params);
    } catch {
      return false;
    }
  });

  if (!matched) {
    annotate({ action: { name: "auth.telegram_webapp.rejected" } });
    return apiError("Unknown Telegram account", 401, {
      errorCode: "auth.telegram.not_linked",
    });
  }

  annotate({
    action: { name: "auth.telegram_webapp" },
    meta: { user_id: matched.id },
  });

  return finishLogin({
    user: {
      id: matched.id,
      username: matched.username,
      onboardingCompletedAt: matched.onboardingCompletedAt,
      deletionRequestedAt: matched.deletionRequestedAt,
      deletionPurgeAt: matched.deletionPurgeAt,
    },
    request,
    ip,
    userAgent: request.headers.get("user-agent"),
    source: "login.telegram_webapp",
  });
});
