/**
 * v0.5.4 ios-coord — daily mood-reminder dispatcher.
 *
 * The reminder cron fires every 15 minutes (same cadence as the
 * medication-reminder loop in `reminder-worker.ts`). When the cron lands
 * inside the user's chosen hour (`notificationPrefs.mood.reminderHour`,
 * default 22:00) in their local timezone, this module:
 *
 *   1. Skips users who haven't opted in (`User.moodReminderEnabled = false`).
 *   2. Skips users who already logged a mood entry for the local date.
 *   3. Skips users who already received a mood reminder today
 *      (idempotency via `MoodReminderDispatch` row).
 *   4. Dispatches a `MOOD_REMINDER` notification with a locale-aware
 *      title + body. The ledger row is written only after the dispatcher
 *      confirms at least one channel delivered successfully, so a
 *      transient APNs / network blip leaves the next tick free to retry.
 *
 * Why a separate module instead of folding it into reminder-worker.ts:
 * the worker is already 1800 LOC. Splitting the mood-reminder logic out
 * keeps the test surface focused and lets the unit tests run without
 * booting pg-boss.
 */
import { ACTIVE_ACCOUNT } from "@/lib/account-deletion/active-account";
import type { PrismaClient } from "@/generated/prisma/client";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { coerceLocale } from "@/lib/i18n/config";
import { resolveJobLocale } from "@/lib/i18n/job-locale";
import { wallClockInTz } from "@/lib/tz/wall-clock";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { getEvent } from "@/lib/logging/context";
import { isModuleEnabled } from "@/lib/modules/gate";
import {
  DEFAULT_MOOD_REMINDER_HOUR,
  resolveMoodReminderHour,
} from "@/lib/validations/notification-prefs";
import { MOOD_LATER_MINUTES } from "@/lib/mood/put-off-minutes";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";

/**
 * Default hour of day (in the user's local timezone) at which the mood
 * reminder fires when the user has not set a custom hour. 22:00 is late
 * enough that a "did you forget to log?" nudge lands in the user's
 * wind-down window without colliding with dinner or the
 * medication-reminder hot path.
 *
 * The hour is now per-user (`notificationPrefs.mood.reminderHour`,
 * 0–23); this constant is the fallback for an unset value, preserving
 * the legacy hardcoded behaviour. Exported so the unit tests can pin
 * the contract without scraping the handler internals.
 */
export const MOOD_REMINDER_LOCAL_HOUR = DEFAULT_MOOD_REMINDER_HOUR;

/** The prompt comes back at a tick within this long of the time it was put off to. */
const LATER_WINDOW_MS = 60 * 60_000;

const LATER_PREFIX = "later:";

/** A prompt that was put off, as a row in the event ledger; one an account. */
const PUT_OFF = {
  eventType: "MOOD_REMINDER",
  dedupKey: { startsWith: LATER_PREFIX },
};

/**
 * Put the prompt of `localDate` off. The row is dated at the instant the
 * prompt comes back; the day's own dispatch row stays, so the tick does not
 * send the prompt again before then.
 */
export async function putOffMoodPrompt(
  prisma: PrismaClient,
  userId: string,
  localDate: string,
  now: Date,
): Promise<void> {
  await prisma.$transaction([
    prisma.notificationEvent.deleteMany({
      where: { recordUserId: userId, ...PUT_OFF },
    }),
    prisma.notificationEvent.create({
      data: {
        recordUserId: userId,
        eventType: "MOOD_REMINDER",
        dedupKey: `${LATER_PREFIX}${localDate}`,
        createdAt: new Date(now.getTime() + MOOD_LATER_MINUTES * 60_000),
      },
    }),
  ]);
}

/** A prompt that was put off: the local day of the tap and when it is due. */
interface PutOffPrompt {
  localDate: string;
  dueAt: Date;
}

/** Each account's prompt that was put off, due back now or still to come. */
async function promptsPutOff(
  prisma: PrismaClient,
  now: Date,
): Promise<Map<string, PutOffPrompt>> {
  // account-deletion: matched against the active accounts the tick has read
  const rows = await prisma.notificationEvent.findMany({
    where: {
      ...PUT_OFF,
      createdAt: { gt: new Date(now.getTime() - LATER_WINDOW_MS) },
    },
    select: { recordUserId: true, dedupKey: true, createdAt: true },
  });
  return new Map(
    rows.map((r) => [
      r.recordUserId,
      {
        localDate: r.dedupKey.slice(LATER_PREFIX.length),
        dueAt: r.createdAt,
      },
    ]),
  );
}

/**
 * When the prompt that was put off went out. An entry since then answers it,
 * whichever day the entry is filed under. Without a record of it, the tap.
 */
async function promptedAt(
  prisma: PrismaClient,
  userId: string,
  putOff: PutOffPrompt,
): Promise<Date> {
  const last = await prisma.moodReminderDispatch.findFirst({
    where: { userId, dispatchedAt: { lt: putOff.dueAt } },
    orderBy: { dispatchedAt: "desc" },
    select: { dispatchedAt: true },
  });
  return (
    last?.dispatchedAt ??
    new Date(putOff.dueAt.getTime() - MOOD_LATER_MINUTES * 60_000)
  );
}

/**
 * Take a prompt that was put off, before it is sent: its row goes, which only
 * one worker can do. `ownDay` is the day whose own prompt this one stands in
 * for, or null; it counts as prompted, so its hour does not ask again.
 * Answers how to give both back when the delivery fails, or null when another
 * worker has it.
 */
async function claimPutOff(
  prisma: PrismaClient,
  userId: string,
  putOff: PutOffPrompt,
  ownDay: string | null,
  now: Date,
): Promise<(() => Promise<void>) | null> {
  const row = {
    eventType: PUT_OFF.eventType,
    dedupKey: `${LATER_PREFIX}${putOff.localDate}`,
    createdAt: putOff.dueAt,
  };
  return prisma.$transaction(async (tx) => {
    const { count } = await tx.notificationEvent.deleteMany({
      where: { recordUserId: userId, ...row },
    });
    if (count === 0) return null;
    const waitAgain = () =>
      prisma.notificationEvent.create({
        data: { recordUserId: userId, ...row },
      });
    if (!ownDay) {
      return async () => {
        await waitAgain();
      };
    }
    const day = { userId_date: { userId, date: ownDay } };
    const before = await tx.moodReminderDispatch.findUnique({
      where: day,
      select: { dispatchedAt: true },
    });
    await tx.moodReminderDispatch.upsert({
      where: day,
      create: { userId, date: ownDay, dispatchedAt: now },
      update: { dispatchedAt: now },
    });
    return async () => {
      await prisma.$transaction([
        waitAgain(),
        before
          ? prisma.moodReminderDispatch.update({ where: day, data: before })
          : prisma.moodReminderDispatch.delete({ where: day }),
      ]);
    };
  });
}

export interface MoodReminderSummary {
  candidatesScanned: number;
  inWindow: number;
  dispatched: number;
  skippedAlreadyLogged: number;
  skippedAlreadyDispatched: number;
  skippedOutsideWindow: number;
  skippedModuleDisabled: number;
  skippedNoChannel: number;
  failed: number;
}

/**
 * Pure decision predicate: should the worker fire a mood reminder for
 * this user at this instant?
 *
 * Returns the local YYYY-MM-DD date string when the answer is "fire";
 * returns `null` when the answer is "skip" — covers both
 * "outside-window" and "opt-out". Callers branch on the return value.
 *
 * Pulled out as a pure helper so the unit tests can pin the
 * window-boundary contract (21:59 → null, 22:00 → date, 22:59 → date,
 * 23:00 → null) without touching the DB.
 */
export function evaluateMoodReminderWindow(
  user: {
    timezone: string;
    moodReminderEnabled: boolean;
    /**
     * Per-user local-time hour (0–23). Optional: an omitted value
     * resolves to the default 22:00 so existing callers keep the
     * legacy window.
     */
    reminderHour?: number;
  },
  now: Date,
): { fire: boolean; localDate: string | null; localHour: number } {
  if (!user.moodReminderEnabled) {
    return { fire: false, localDate: null, localHour: -1 };
  }
  const targetHour = user.reminderHour ?? MOOD_REMINDER_LOCAL_HOUR;
  const tz = user.timezone || DEFAULT_TIMEZONE;
  const parts = wallClockInTz(now, tz);
  const inWindow = parts.hour === targetHour;
  return {
    fire: inWindow,
    localDate: inWindow ? userDayKey(now, tz) : null,
    localHour: parts.hour,
  };
}

/**
 * The day a prompt that was put off stands in for: sent in the day's own hour
 * or the one before it, it is that day's prompt too. At any other time null,
 * and the day still asks at its hour.
 */
function ownDay(
  hours: Parameters<typeof evaluateMoodReminderWindow>[0],
  now: Date,
): string | null {
  const inAnHour = new Date(now.getTime() + 60 * 60_000);
  return (
    evaluateMoodReminderWindow(hours, now).localDate ??
    evaluateMoodReminderWindow(hours, inAnHour).localDate
  );
}

/**
 * Build the localised title + body for the mood reminder push. Pulled
 * out so a future template change doesn't require re-running the whole
 * handler in tests.
 */
export function buildMoodReminderPayload(locale: string | null | undefined): {
  title: string;
  body: string;
} {
  const t = getServerTranslator(coerceLocale(locale)).t;
  return {
    title: t("moodReminders.dailyTitle"),
    body: t("moodReminders.dailyBody"),
  };
}

/**
 * Run one mood-reminder cron tick. Iterates every user with
 * `moodReminderEnabled = true`, checks the per-user local-time window,
 * and dispatches a `MOOD_REMINDER` notification when warranted.
 *
 * The dedup ledger (`MoodReminderDispatch`) is the idempotency anchor:
 * the `(userId, date)` unique constraint guarantees that two parallel
 * workers (or a re-tick inside the same hour) won't double-fire. The
 * ledger row is inserted only after the dispatcher confirms at least
 * one channel delivered, so a transient APNs blip leaves the slot free
 * for the next tick to retry rather than silently nuking the day's
 * nudge.
 *
 * Per-user processing is wrapped in its own try/catch so a single bad
 * row (corrupt timezone, dispatcher exception) cannot abort the rest
 * of the tick.
 */
export async function runMoodReminderTick(
  prisma: PrismaClient,
  now: Date,
  options: {
    dispatch?: typeof dispatchNotification;
    /**
     * v1.18.0 module gate — injectable so the unit tests pin the
     * disabled-module skip without booting the gate's DB reads. Defaults
     * to the real `isModuleEnabled` resolver.
     */
    isModuleEnabled?: typeof isModuleEnabled;
  } = {},
): Promise<MoodReminderSummary> {
  const dispatchImpl = options.dispatch ?? dispatchNotification;
  const moduleGate = options.isModuleEnabled ?? isModuleEnabled;

  const summary: MoodReminderSummary = {
    candidatesScanned: 0,
    inWindow: 0,
    dispatched: 0,
    skippedAlreadyLogged: 0,
    skippedAlreadyDispatched: 0,
    skippedOutsideWindow: 0,
    skippedModuleDisabled: 0,
    skippedNoChannel: 0,
    failed: 0,
  };

  const candidates = await prisma.user.findMany({
    where: { moodReminderEnabled: true, ...ACTIVE_ACCOUNT },
    select: { id: true, timezone: true, locale: true, notificationPrefs: true },
  });

  const putOffs = await promptsPutOff(prisma, now);

  for (const user of candidates) {
    summary.candidatesScanned += 1;
    try {
      const hours = {
        timezone: user.timezone,
        moodReminderEnabled: true,
        reminderHour: resolveMoodReminderHour(user.notificationPrefs),
      };
      const decision = evaluateMoodReminderWindow(hours, now);

      const waiting = putOffs.get(user.id);
      const putOff = waiting && waiting.dueAt <= now ? waiting : null;
      const localDate = putOff
        ? userDayKey(now, user.timezone || DEFAULT_TIMEZONE)
        : decision.localDate;
      if (!localDate) {
        summary.skippedOutsideWindow += 1;
        continue;
      }

      summary.inWindow += 1;

      // The prompt comes at the time the person chose, not at its hour too.
      if (waiting && !putOff) {
        summary.skippedAlreadyDispatched += 1;
        continue;
      }

      // v1.18.0 module gate — a user who turned the Mood module off never
      // receives its reminder. Checked after the window gate so the gate
      // read only fires for the in-window cohort, not every opted-in user.
      if (!(await moduleGate(user.id, "mood"))) {
        summary.skippedModuleDisabled += 1;
        getEvent()?.addMeta("mood_reminder.skipped_module_disabled", user.id);
        continue;
      }

      // Cheaper guard first: the ledger lookup is a single indexed row
      // while the mood-entry scan touches today's mood writes.
      const existingDispatch = putOff
        ? null
        : await prisma.moodReminderDispatch.findUnique({
            where: { userId_date: { userId: user.id, date: localDate } },
            select: { id: true },
          });
      if (existingDispatch) {
        summary.skippedAlreadyDispatched += 1;
        continue;
      }

      const existingMood = await prisma.moodEntry.findFirst({
        // v1.7.0 sync — a tombstoned entry no longer counts as "logged
        // today", so a deleted entry must not suppress the daily nudge.
        where: {
          userId: user.id,
          deletedAt: null,
          ...(putOff
            ? {
                OR: [
                  { date: putOff.localDate },
                  {
                    moodLoggedAt: {
                      gte: await promptedAt(prisma, user.id, putOff),
                    },
                  },
                ],
              }
            : { date: localDate }),
        },
        select: { id: true },
      });
      if (existingMood) {
        // Answered; from here the prompt of the day's own hour counts again.
        if (putOff) {
          await prisma.notificationEvent.deleteMany({
            where: { recordUserId: user.id, ...PUT_OFF },
          });
        }
        summary.skippedAlreadyLogged += 1;
        continue;
      }

      const { title, body } = buildMoodReminderPayload(
        await resolveJobLocale(user.locale),
      );

      const giveBack = putOff
        ? await claimPutOff(prisma, user.id, putOff, ownDay(hours, now), now)
        : null;
      if (putOff && !giveBack) {
        summary.skippedAlreadyDispatched += 1;
        continue;
      }

      const outcome = await dispatchImpl({
        eventType: "MOOD_REMINDER",
        userId: user.id,
        title,
        message: body,
        metadata: {
          scheduledAt: now.toISOString(),
          localDate,
        },
      });

      // No channel succeeded — leave the ledger slot empty so the next
      // tick can retry once the user adds a channel or the upstream
      // recovers. The "at most once" trade is: extremely-rare
      // concurrent-worker race may emit two pushes; in exchange a
      // transient blip never silently nukes the nudge for the day.
      if (!outcome.dispatched) {
        await giveBack?.();
        summary.skippedNoChannel += 1;
        continue;
      }

      if (putOff) {
        summary.dispatched += 1;
        continue;
      }

      try {
        await prisma.moodReminderDispatch.create({
          data: { userId: user.id, date: localDate, dispatchedAt: now },
        });
        summary.dispatched += 1;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        if (
          message.includes("P2002") ||
          message.includes("Unique constraint")
        ) {
          // Lost a race against a parallel worker that also dispatched
          // successfully — both pushed, only one ledger row survives.
          // Count it as dispatched anyway (the user got the push).
          summary.dispatched += 1;
        } else {
          throw err;
        }
      }
    } catch (err: unknown) {
      summary.failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      getEvent()?.addWarning(
        `mood-reminder per-user dispatch failed for ${user.id}: ${message}`,
      );
    }
  }

  return summary;
}
