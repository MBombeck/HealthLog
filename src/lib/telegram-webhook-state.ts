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
import {
  isTelegramBotTokenRejected,
  setTelegramWebhook,
  type TelegramWebhookRefusal,
} from "@/lib/telegram";
import { configuredAppUrls } from "@/lib/http/app-url";

export type TelegramWebhookState = "active" | "unreachable";

/** The ports Telegram delivers webhooks to. */
const WEBHOOK_PORTS = new Set(["80", "88", "443", "8443"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * Why a channel is send only, as the catalogue code of its sentence under
 * `apiErrors`: the address or the secret this server checks itself, or the
 * reason Telegram named when it refused the webhook. Shown to the operator
 * (admin status, support report), never on the person's card.
 */
export type TelegramSendOnlyReason =
  | "telegram.appUrl.missing"
  | "telegram.appUrl.invalid"
  | "telegram.webhook.notHttps"
  | "telegram.webhook.localhost"
  | "telegram.webhook.portNotAllowed"
  | "telegram.webhook.secretMissing"
  | Exclude<TelegramWebhookRefusal, "telegram.webhook.invalidToken">;

/**
 * The webhook address Telegram would deliver to and this server would answer,
 * or why it could not work: `APP_URL` missing, unparseable, not HTTPS, local,
 * or on a port Telegram refuses, or no `TELEGRAM_WEBHOOK_SECRET`, without
 * which `/api/telegram/webhook` refuses every update. A reason is the one rule
 * for send only. Telegram makes the final call on the address; this only
 * spares it the request.
 */
export function telegramWebhookTarget():
  { url: string } | { reason: TelegramSendOnlyReason } {
  if (!process.env.TELEGRAM_WEBHOOK_SECRET) {
    return { reason: "telegram.webhook.secretMissing" };
  }
  const appUrl =
    configuredAppUrls()[0]?.href ??
    envValue("APP_URL") ??
    envValue("NEXT_PUBLIC_APP_URL");
  if (!appUrl) return { reason: "telegram.appUrl.missing" };
  let base: URL;
  try {
    base = new URL(appUrl);
  } catch {
    return { reason: "telegram.appUrl.invalid" };
  }
  if (base.protocol !== "https:")
    return { reason: "telegram.webhook.notHttps" };
  if (LOCAL_HOSTS.has(base.hostname.toLowerCase())) {
    return { reason: "telegram.webhook.localhost" };
  }
  if (base.port && !WEBHOOK_PORTS.has(base.port)) {
    return { reason: "telegram.webhook.portNotAllowed" };
  }
  return { url: new URL("/api/telegram/webhook", base).toString() };
}

export type TelegramWebhookOutcome =
  | { state: "active" }
  | { state: "unreachable"; reason: TelegramSendOnlyReason }
  | { state: "token_rejected" }
  | { state: "no_answer" };

/**
 * Register the webhook for this bot. `token_rejected` when Telegram refuses
 * the token itself, which no address can fix and which would fail every send
 * too; `no_answer` when Telegram was not reached, which says nothing about
 * the address; otherwise the channel works, with or without the way back.
 */
export async function registerTelegramWebhook(
  botToken: string,
): Promise<TelegramWebhookOutcome> {
  const target = telegramWebhookTarget();
  if ("url" in target) {
    const registered = await setTelegramWebhook(
      botToken,
      target.url,
      process.env.TELEGRAM_WEBHOOK_SECRET,
    );
    if (registered.ok) return { state: "active" };
    if (registered.reason === null) return { state: "no_answer" };
    if (registered.reason === "telegram.webhook.invalidToken") {
      return { state: "token_rejected" };
    }
    return { state: "unreachable", reason: registered.reason };
  }
  // Nothing was sent to Telegram, so the token is asked about on its own.
  return (await isTelegramBotTokenRejected(botToken))
    ? { state: "token_rejected" }
    : { state: "unreachable", reason: target.reason };
}

/**
 * The stored columns for an outcome: when and why it was unreachable.
 * Telegram not answering leaves a channel that was already on, with the same
 * bot, as it was: its webhook stands at Telegram (`keepsRunning`, no columns
 * to write). Any other channel is send only until a later registration gets
 * through, since a switch-off removed its webhook.
 */
export function webhookColumnsFor(
  outcome: TelegramWebhookOutcome,
  { keepsRunning = false, now = new Date() } = {},
): {
  webhookUnreachableAt?: Date | null;
  webhookUnreachableReason?: string | null;
} {
  if (outcome.state === "no_answer") {
    if (keepsRunning) return {};
    return {
      webhookUnreachableAt: now,
      webhookUnreachableReason: "telegram.webhook.registrationFailed",
    };
  }
  return outcome.state === "unreachable"
    ? { webhookUnreachableAt: now, webhookUnreachableReason: outcome.reason }
    : { webhookUnreachableAt: null, webhookUnreachableReason: null };
}

/** The state a channel row stands in. */
export function telegramWebhookState(row: {
  webhookUnreachableAt: Date | null;
}): TelegramWebhookState {
  return row.webhookUnreachableAt ? "unreachable" : "active";
}

/** Switched-on Telegram channels that send without the way back. */
const SEND_ONLY_TELEGRAM = {
  type: "TELEGRAM",
  enabled: true,
  webhookUnreachableAt: { not: null },
} as const;

/**
 * The send-only channels by reason, most frequent first, for the admin status
 * and the support report.
 */
export async function sendOnlyTelegramReasons(): Promise<
  Array<{ reason: string; count: number }>
> {
  const rows = await prisma.notificationChannel.groupBy({
    by: ["webhookUnreachableReason"],
    where: SEND_ONLY_TELEGRAM,
    _count: { _all: true },
  });
  return rows
    .map((row) => ({
      reason:
        row.webhookUnreachableReason ?? "telegram.webhook.registrationFailed",
      count: row._count._all,
    }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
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
  // While the address or the secret rules the webhook out, nothing Telegram
  // could say changes that: the pass asks it nothing and only brings every
  // mark's reason up to date.
  const target = telegramWebhookTarget();
  if (!("url" in target)) {
    await prisma.notificationChannel.updateMany({
      where: SEND_ONLY_TELEGRAM,
      data: { webhookUnreachableReason: target.reason },
    });
    return { checked: 0, restored: 0 };
  }
  const rows = await prisma.notificationChannel.findMany({
    where: SEND_ONLY_TELEGRAM,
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
    const outcome = await registerTelegramWebhook(botToken);
    // Not answered: nothing learned, the mark stays as it is.
    if (outcome.state === "token_rejected" || outcome.state === "no_answer") {
      continue;
    }
    // Bound to the row still being on and marked: a channel switched off
    // during the pass keeps the state its switch wrote. A channel that stays
    // unreachable keeps its time and takes Telegram's latest reason.
    const cleared = await prisma.notificationChannel.updateMany({
      where: { id: row.id, ...SEND_ONLY_TELEGRAM },
      data:
        outcome.state === "active"
          ? webhookColumnsFor(outcome)
          : { webhookUnreachableReason: outcome.reason },
    });
    if (outcome.state !== "active") continue;
    restored += cleared.count;
  }
  return { checked: rows.length, restored };
}
