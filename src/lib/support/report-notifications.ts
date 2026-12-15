/**
 * The notification part of the support report: delivery attempts per channel
 * over the last days with their most frequent reasons, and how many switched-on
 * Telegram channels are send only because Telegram cannot reach this server
 * (`src/lib/telegram-webhook-state.ts`). Counts only, never an account.
 */
import { prisma } from "@/lib/db";
import { sendOnlyTelegramReasons } from "@/lib/telegram-webhook-state";
import { supportLine } from "./redact";

/** How far back the notification tallies reach. */
export const SUPPORT_REPORT_NOTIFICATION_DAYS = 7;

export interface NotificationChannelFact {
  channel: string;
  ok: number;
  error: number;
  skipped: number;
  topReasons: Array<[string, number]>;
}

export interface NotificationFacts {
  notifications: NotificationChannelFact[];
  /** Send-only Telegram channels by reason, an `apiErrors` code each. */
  telegramSendOnly: Array<{ reason: string; count: number }>;
}

export async function collectNotificationFacts(
  now: Date,
): Promise<NotificationFacts> {
  const since = new Date(
    now.getTime() - SUPPORT_REPORT_NOTIFICATION_DAYS * 24 * 60 * 60 * 1000,
  );
  const [attemptCounts, reasonCounts, telegramSendOnly] = await Promise.all([
    prisma.pushAttempt.groupBy({
      by: ["channel", "result"],
      where: { createdAt: { gte: since } },
      _count: { _all: true },
    }),
    prisma.pushAttempt.groupBy({
      by: ["channel", "reason"],
      where: { createdAt: { gte: since }, result: { not: "ok" } },
      _count: { _all: true },
    }),
    sendOnlyTelegramReasons(),
  ]);
  const channels = new Map<string, NotificationChannelFact>();
  const channelOf = (channel: string) => {
    const c = channels.get(channel) ?? {
      channel,
      ok: 0,
      error: 0,
      skipped: 0,
      topReasons: [],
    };
    channels.set(channel, c);
    return c;
  };
  for (const row of attemptCounts) {
    const c = channelOf(row.channel);
    if (row.result === "ok") c.ok += row._count._all;
    else if (row.result === "error") c.error += row._count._all;
    else c.skipped += row._count._all;
  }
  for (const row of reasonCounts) {
    channelOf(row.channel).topReasons.push([
      supportLine(row.reason ?? "unspecified", 60),
      row._count._all,
    ]);
  }
  for (const c of channels.values()) {
    c.topReasons = c.topReasons.sort((a, b) => b[1] - a[1]).slice(0, 3);
  }
  return {
    notifications: [...channels.values()].sort((a, b) =>
      a.channel.localeCompare(b.channel),
    ),
    telegramSendOnly,
  };
}

/** The send-only reasons as one report line: `<code> <count>, …`. */
export function sendOnlyLine(
  facts: Pick<NotificationFacts, "telegramSendOnly">,
): string {
  return facts.telegramSendOnly
    .map((r) => `${supportLine(r.reason, 60)} ${r.count}`)
    .join(", ");
}
