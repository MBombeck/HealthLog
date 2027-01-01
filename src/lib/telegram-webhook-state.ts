/**
 * Whether Telegram can reach this server, and the one place that asks.
 *
 * Sending a Telegram message needs nothing from this server's address; button
 * presses and replies come back through the webhook, which Telegram only
 * accepts at a public HTTPS address on port 443, 80, 88 or 8443. A LAN-only
 * instance therefore can send but not receive. Its channel is switched on
 * all the same, as send only: `NotificationChannel.webhookUnreachableAt`
 * holds when the webhook last failed, and the sender leaves every button off
 * while it is set. A message with a button therefore always has a way back.
 *
 * `refreshTelegramWebhooks` keeps that true for every switched-on channel, at
 * worker start and every hour: it registers the webhook again with today's
 * address and secret, and asks Telegram whether deliveries get through.
 *
 * A bot has one webhook. When a second server runs with the same bot (a copy
 * of this one, a test instance), only a start and a save of the card take it:
 * taking it every hour would move the taps back and forth, and a dose taken on
 * the phone would land at whichever server held the bot that hour. The server
 * that lost it sends without buttons and says so.
 */
import { decrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import { envValue } from "@/lib/env";
import { isChannelGloballyEnabled } from "@/lib/app-settings";
import { telegramWebhookSecret } from "@/lib/telegram-webhook-secret";
import {
  deleteTelegramWebhook,
  getTelegramWebhookInfo,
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
 * `apiErrors`: the address this server checks itself, the reason Telegram
 * named when it refused the webhook, or that its deliveries fail. Shown to the
 * operator (admin status, support report), never on the person's card.
 */
export type TelegramSendOnlyReason =
  | "telegram.appUrl.missing"
  | "telegram.appUrl.invalid"
  | "telegram.webhook.notHttps"
  | "telegram.webhook.localhost"
  | "telegram.webhook.portNotAllowed"
  | "telegram.webhook.deliveryFailed"
  | "telegram.webhook.exampleKey"
  | "telegram.webhook.otherServer"
  | Exclude<TelegramWebhookRefusal, "telegram.webhook.invalidToken">;

/**
 * The webhook address Telegram would deliver to, or why it could not work:
 * `APP_URL` missing, unparseable, not HTTPS, local, or on a port Telegram
 * refuses. Telegram makes the final call on the address; this only spares it
 * the request.
 */
export function telegramWebhookTarget():
  { url: string } | { reason: TelegramSendOnlyReason } {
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
  options: { dropPending?: boolean } = {},
): Promise<TelegramWebhookOutcome> {
  const secret = telegramWebhookSecret();
  const target = secret
    ? { ...telegramWebhookTarget(), secret }
    : { reason: "telegram.webhook.exampleKey" as const };
  if ("url" in target) {
    const registered = await setTelegramWebhook(
      botToken,
      target.url,
      target.secret,
      options,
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

/** Switched-on Telegram channels. */
const RUNNING_TELEGRAM = { type: "TELEGRAM", enabled: true } as const;

/** Those that send without the way back. */
const SEND_ONLY_TELEGRAM = {
  ...RUNNING_TELEGRAM,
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

/** The bot token a channel row holds, or null when it cannot be read. */
function botTokenOf(config: string): string | null {
  try {
    const { botToken } = JSON.parse(decrypt(config)) as { botToken?: string };
    return botToken || null;
  } catch {
    return null;
  }
}

/**
 * Remove the bot's webhook after a channel was switched off, unless another
 * switched-on account uses the same bot (one bot may serve a whole household)
 * or the webhook is not this server's: switching Telegram off on a copy must
 * not silence the buttons of the server that keeps the bot.
 */
export async function releaseTelegramWebhook(botToken: string): Promise<void> {
  const rows = await prisma.notificationChannel.findMany({
    where: RUNNING_TELEGRAM,
    select: { config: true },
  });
  if (rows.some((row) => botTokenOf(row.config) === botToken)) return;
  const target = telegramWebhookTarget();
  const info = await getTelegramWebhookInfo(botToken);
  if (!("url" in target) || info?.url !== target.url) return;
  await deleteTelegramWebhook(botToken);
}

/**
 * Failed deliveries count from five minutes after this process started: until
 * then they date from the restart itself, or from the registration before it.
 */
function failuresCountFrom(): Date {
  return new Date(Date.now() - process.uptime() * 1000 + 5 * 60 * 1000);
}

/**
 * Bring one bot's webhook up to date. Registering again is what repairs a
 * secret or an address that changed, since Telegram never tells which secret
 * it holds. A webhook it accepts can still be blocked on the way here (a
 * firewall, a sign-in in front of the server): then its deliveries fail, and
 * the channel is send only. It stays so when Telegram gives a tap up, which
 * looks the same as an open way, until a later start or a save of the card
 * registers afresh; only a tap that got through after the mark clears it here.
 *
 * Taps this server refused with 401 are dropped with the registration that
 * caused it. They wait at Telegram for up to a day, and recording a dose at
 * the hour of the repair, for a button that seemed dead when it was tapped,
 * would be wrong. Taps that wait for any other reason are kept. So nothing is
 * registered before Telegram said what is waiting; the next pass asks again.
 */
async function refreshWebhook(
  botToken: string,
  url: string,
  deliveryFailedAt: Date | null,
  failuresSince: Date,
  takeOver: boolean,
): Promise<TelegramWebhookOutcome> {
  const info = await getTelegramWebhookInfo(botToken);
  if (!info) return { state: "no_answer" };
  if (!takeOver && info.url && info.url !== url) {
    return { state: "unreachable", reason: "telegram.webhook.otherServer" };
  }
  const waiting = info.pending_update_count > 0;
  const failedAt =
    info.url === url ? new Date((info.last_error_date ?? 0) * 1000) : null;
  if (
    failedAt &&
    failedAt >= failuresSince &&
    (waiting || (deliveryFailedAt && failedAt > deliveryFailedAt))
  ) {
    return { state: "unreachable", reason: "telegram.webhook.deliveryFailed" };
  }
  return registerTelegramWebhook(botToken, {
    dropPending: waiting && /\b401\b/.test(info.last_error_message ?? ""),
  });
}

/**
 * Refresh the webhook of every switched-on channel, once per bot, and write
 * what came of it: the mark is set where the way back is gone and cleared
 * where it works. A refused token leaves the row to the sender, which reports
 * it on the next send; no answer from Telegram leaves it as it is. `takeOver`
 * also claims a bot whose webhook stands at another address, as a start does.
 */
export async function refreshTelegramWebhooks({
  failuresSince = failuresCountFrom(),
  takeOver = false,
}: { failuresSince?: Date; takeOver?: boolean } = {}): Promise<{
  checked: number;
  restored: number;
  marked: number;
}> {
  if (!(await isChannelGloballyEnabled("TELEGRAM"))) {
    return { checked: 0, restored: 0, marked: 0 };
  }
  // While the address rules the webhook out, nothing Telegram could say
  // changes that, so it is asked nothing.
  const target = telegramWebhookTarget();
  if (!("url" in target)) {
    const marked = await markSendOnly({}, target.reason);
    return { checked: 0, restored: 0, marked };
  }
  const rows = await prisma.notificationChannel.findMany({
    where: RUNNING_TELEGRAM,
    select: {
      id: true,
      config: true,
      webhookUnreachableAt: true,
      webhookUnreachableReason: true,
    },
  });
  const bots = new Map<string, { ids: string[]; failedAt: Date | null }>();
  for (const row of rows) {
    const botToken = botTokenOf(row.config);
    if (!botToken) continue;
    const bot = bots.get(botToken) ?? { ids: [], failedAt: null };
    bot.ids.push(row.id);
    if (row.webhookUnreachableReason === "telegram.webhook.deliveryFailed") {
      bot.failedAt ??= row.webhookUnreachableAt;
    }
    bots.set(botToken, bot);
  }
  let restored = 0;
  let marked = 0;
  for (const [botToken, bot] of bots) {
    const outcome = await refreshWebhook(
      botToken,
      target.url,
      bot.failedAt,
      failuresSince,
      takeOver,
    );
    // Both writes are bound to the row still being switched on: a channel
    // switched off during the pass keeps the state its switch wrote.
    const mine = { id: { in: bot.ids } };
    if (outcome.state === "unreachable") {
      marked += await markSendOnly(mine, outcome.reason);
    } else if (outcome.state === "active") {
      const cleared = await prisma.notificationChannel.updateMany({
        where: { ...SEND_ONLY_TELEGRAM, ...mine },
        data: webhookColumnsFor(outcome),
      });
      restored += cleared.count;
    }
  }
  return { checked: rows.length, restored, marked };
}

/**
 * Mark the switched-on channels as send only with this reason and return how
 * many are newly so. One marked before keeps its time and takes the reason.
 */
async function markSendOnly(
  where: { id?: { in: string[] } },
  reason: TelegramSendOnlyReason,
): Promise<number> {
  await prisma.notificationChannel.updateMany({
    where: { ...SEND_ONLY_TELEGRAM, ...where },
    data: { webhookUnreachableReason: reason },
  });
  const { count } = await prisma.notificationChannel.updateMany({
    where: { ...RUNNING_TELEGRAM, ...where, webhookUnreachableAt: null },
    data: webhookColumnsFor({ state: "unreachable", reason }),
  });
  return count;
}
