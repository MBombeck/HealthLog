/**
 * Whether Telegram can reach this server, and the one place that asks.
 *
 * Sending a Telegram message needs nothing from this server's address; button
 * presses and replies come back through the webhook, which Telegram only
 * accepts at a public HTTPS address on port 443, 80, 88 or 8443. A LAN-only
 * instance therefore can send but not receive. Its channel is switched on
 * all the same, as send only: `NotificationChannel.webhookUnreachableAt`
 * holds when the registration last failed, the sender leaves every button
 * off while it is set, and registration is tried again whenever the card is
 * saved and once a day (`retryUnreachableTelegramWebhooks`).
 */
import { decrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { envValue } from "@/lib/env";
import { isChannelGloballyEnabled } from "@/lib/app-settings";
import { isTelegramBotTokenRejected, setTelegramWebhook } from "@/lib/telegram";

export type TelegramWebhookState = "active" | "unreachable";

/** The ports Telegram delivers webhooks to. */
const WEBHOOK_PORTS = new Set(["80", "88", "443", "8443"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * The webhook address Telegram would accept for this server, or null when
 * `APP_URL` is missing, unparseable, not HTTPS, local, or on a port Telegram
 * refuses. Telegram makes the final call; this only spares it the request.
 */
export function telegramWebhookUrl(): string | null {
  const appUrl = envValue("APP_URL") ?? envValue("NEXT_PUBLIC_APP_URL");
  if (!appUrl) return null;
  let base: URL;
  try {
    base = new URL(appUrl);
  } catch {
    return null;
  }
  if (base.protocol !== "https:") return null;
  if (LOCAL_HOSTS.has(base.hostname.toLowerCase())) return null;
  if (base.port && !WEBHOOK_PORTS.has(base.port)) return null;
  return new URL("/api/telegram/webhook", base).toString();
}

/**
 * Register the webhook for this bot. `token_rejected` when Telegram refuses
 * the token itself, which no address can fix and which would fail every send
 * too; otherwise the channel works, with or without the way back.
 */
export async function registerTelegramWebhook(
  botToken: string,
): Promise<TelegramWebhookState | "token_rejected"> {
  const url = telegramWebhookUrl();
  if (
    url &&
    (await setTelegramWebhook(
      botToken,
      url,
      process.env.TELEGRAM_WEBHOOK_SECRET,
    ))
  ) {
    return "active";
  }
  return (await isTelegramBotTokenRejected(botToken))
    ? "token_rejected"
    : "unreachable";
}

/** The stored column for a state: when it was found unreachable, or null. */
export function webhookUnreachableAtFor(
  state: TelegramWebhookState,
  now: Date = new Date(),
): Date | null {
  return state === "unreachable" ? now : null;
}

/** The state a channel row stands in. */
export function telegramWebhookState(row: {
  webhookUnreachableAt: Date | null;
}): TelegramWebhookState {
  return row.webhookUnreachableAt ? "unreachable" : "active";
}

/**
 * Try the registration again for every switched-on send-only channel, and
 * clear the mark where it now succeeds. A channel that stays unreachable,
 * or whose token Telegram refuses, keeps its mark: the sender reports a
 * refused token on the next send.
 */
export async function retryUnreachableTelegramWebhooks(): Promise<{
  checked: number;
  restored: number;
}> {
  if (!(await isChannelGloballyEnabled("TELEGRAM"))) {
    return { checked: 0, restored: 0 };
  }
  const rows = await prisma.notificationChannel.findMany({
    where: {
      type: "TELEGRAM",
      enabled: true,
      webhookUnreachableAt: { not: null },
    },
    select: { id: true, config: true },
    orderBy: { webhookUnreachableAt: "asc" },
    take: 500,
  });
  let restored = 0;
  for (const row of rows) {
    let botToken: string | undefined;
    try {
      botToken = (JSON.parse(decrypt(row.config)) as { botToken?: string })
        .botToken;
    } catch {
      continue;
    }
    if (!botToken) continue;
    if ((await registerTelegramWebhook(botToken)) !== "active") continue;
    await prisma.notificationChannel.update({
      where: { id: row.id },
      data: { webhookUnreachableAt: null },
    });
    restored += 1;
  }
  return { checked: rows.length, restored };
}
