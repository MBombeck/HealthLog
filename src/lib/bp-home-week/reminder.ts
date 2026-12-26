/**
 * The two reminders a day of a running home blood pressure week.
 *
 * Not a mechanism of its own: it rides the check-up reminder's tick, event
 * type and per-channel preferences (`MEASUREMENT_REMINDER`) and claims each
 * window once in the same `notification_events` ledger, as the treatment
 * series does. No row in the check-up list stands behind it, because such a
 * row would be satisfied by the first reading and shown among the check-ups.
 *
 * It goes out in the hour the person chose, on the clock their profile is set
 * to now, as every other reminder does, and stays quiet once the window has
 * its pair. While a reading waits for its second the tick waits too: the
 * person is at it. The state is worked out from the readings on the server
 * (`read.ts`), so a reading still on a phone does not hold it back.
 */
import type { PrismaClient } from "@/generated/prisma/client";

import { ownedByActiveAccount } from "@/lib/account-deletion/active-account";
import { coerceLocale, type Locale } from "@/lib/i18n/config";
import { resolveJobLocale } from "@/lib/i18n/job-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { getEvent } from "@/lib/logging/context";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { claimNotificationEvent } from "@/lib/notifications/reminder-dedup";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { shiftDateKey, userDayKey, validTimezoneOr } from "@/lib/tz/format";
import { wallClockInTz } from "@/lib/tz/wall-clock";

import { BP_HOME_WEEK_PATH } from "./constants";
import { readBpHomeWeek } from "./read";
import { BP_WEEK_DAYS, type BpWeekSlot } from "./rule";

/**
 * The push category the app knows this reminder by. Its own, because the
 * check-up reminder's offers "Done", and there is nothing here to tick off.
 */
export const BP_HOME_WEEK_CATEGORY = "BP_HOME_WEEK";

/** A claim holds for its window; the key names the day and the window. */
const CLAIM_LOOKBACK_MS = 48 * 60 * 60 * 1000;

export interface BpWeekReminderSummary {
  candidates: number;
  dispatched: number;
  skippedNotDue: number;
  skippedDone: number;
  skippedAlreadyClaimed: number;
  skippedNoChannel: number;
  failed: number;
}

export function buildBpWeekReminderPayload(
  locale: Locale | string | null,
  slot: BpWeekSlot,
): { title: string; message: string } {
  const { t } = getServerTranslator(coerceLocale(locale));
  return {
    title: t(
      slot === "morning"
        ? "insights.bpHomeWeek.pushTitleMorning"
        : "insights.bpHomeWeek.pushTitleEvening",
    ),
    message: t("insights.bpHomeWeek.pushBody"),
  };
}

export async function runBpHomeWeekReminderTick(
  prisma: PrismaClient,
  now: Date,
  options: { dispatch?: typeof dispatchNotification } = {},
): Promise<BpWeekReminderSummary> {
  const dispatchImpl = options.dispatch ?? dispatchNotification;
  const summary: BpWeekReminderSummary = {
    candidates: 0,
    dispatched: 0,
    skippedNotDue: 0,
    skippedDone: 0,
    skippedAlreadyClaimed: 0,
    skippedNoChannel: 0,
    failed: 0,
  };

  // Every zone's today lies within a day of the server's; the exact day is
  // decided per week below.
  const serverToday = userDayKey(now, "UTC");
  const rows = await prisma.bpHomeWeek.findMany({
    where: ownedByActiveAccount({
      cancelledAt: null,
      startDay: {
        gte: dayKeyAsUtcMidnight(shiftDateKey(serverToday, -BP_WEEK_DAYS)),
        lte: dayKeyAsUtcMidnight(shiftDateKey(serverToday, 1)),
      },
    }),
    orderBy: [{ startDay: "desc" }, { createdAt: "desc" }, { id: "desc" }],
    include: { user: { select: { locale: true, timezone: true } } },
  });

  const seen = new Set<string>();
  for (const { user, ...week } of rows) {
    // The newest week is the one that runs; an older one can overlap it only
    // on the evening it finished early.
    if (seen.has(week.userId)) continue;
    seen.add(week.userId);
    if (!week.reminders) continue;
    summary.candidates += 1;
    try {
      const zone = validTimezoneOr(user.timezone, week.timeZone);
      const { hour } = wallClockInTz(now, zone);
      const slot: BpWeekSlot | null =
        hour === week.morningHour
          ? "morning"
          : hour === week.eveningHour
            ? "evening"
            : null;
      const today = userDayKey(now, zone);
      const view = slot ? await readBpHomeWeek(week, now, prisma) : null;
      const day = view?.days.find((d) => d.day === today);
      if (!slot || !view || !day || view.status !== "active") {
        summary.skippedNotDue += 1;
        continue;
      }
      if (day[slot].state !== "open") {
        summary.skippedDone += 1;
        continue;
      }

      const claim = {
        recordUserId: week.userId,
        eventType: "MEASUREMENT_REMINDER",
        dedupKey: `bp-home-week:${week.id}:${today}:${slot}`,
      };
      const release = () =>
        prisma.notificationEvent.deleteMany({ where: claim }).catch(() => {});
      const claimed = await claimNotificationEvent(prisma, {
        ...claim,
        since: new Date(now.getTime() - CLAIM_LOOKBACK_MS),
        at: now,
      });
      if (!claimed) {
        summary.skippedAlreadyClaimed += 1;
        continue;
      }

      const own = buildBpWeekReminderPayload(
        await resolveJobLocale(user.locale),
        slot,
      );
      let outcome: Awaited<ReturnType<typeof dispatchImpl>>;
      try {
        outcome = await dispatchImpl({
          eventType: "MEASUREMENT_REMINDER",
          userId: week.userId,
          title: own.title,
          message: own.message,
          renderForRecipient: (locale: Locale) =>
            buildBpWeekReminderPayload(locale, slot),
          suppressActions: true,
          apnsCategory: BP_HOME_WEEK_CATEGORY,
          metadata: {
            scheduledAt: now.toISOString(),
            bpHomeWeekId: week.id,
            bpHomeWeekSlot: slot,
            webPushTag: `bp-home-week:${week.id}`,
            url: BP_HOME_WEEK_PATH,
          },
        });
      } catch (err) {
        await release();
        throw err;
      }
      if (outcome.dispatched) summary.dispatched += 1;
      else {
        // Nothing took it: the next run in this hour may try again.
        if (outcome.channelsAttempted > 0) await release();
        summary.skippedNoChannel += 1;
      }
    } catch (err: unknown) {
      summary.failed += 1;
      getEvent()?.addWarning(
        `bp-home-week reminder failed for ${week.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
  return summary;
}
