/**
 * v1.17.1 — Vorsorge (measurement) reminder dispatcher.
 *
 * Mirrors the mood-reminder cron (`mood-reminder.ts`): a separate module,
 * a pure due-predicate, a `runMeasurementReminderTick(prisma, now)`
 * runner. The cron fires every 15 minutes so it picks up every IANA
 * timezone crossing the reminder's `notifyHour` without one cron entry
 * per zone.
 *
 * Differences from the mood reminder:
 *
 *   1. What a delivered reminder does to the row depends on its cadence.
 *      A rolling reminder ("every N days", anchored on its last reading),
 *      a calendar rule whose next slot is more than a week away (a yearly
 *      check-up), and a reminder with no next slot at all (a one-shot) stay
 *      due until they are satisfied, skipped or snoozed, so the start page
 *      and the check-up card keep showing them as due and then overdue;
 *      rolling them on silently filed an open task under a later slot. While
 *      one stays open it is reminded again every N days for a rolling
 *      interval, at most once a week, gated on `lastNotifiedAt` (see
 *      `isCheckupRepeatHeld`). A calendar rule that recurs within the week
 *      rolls on to its next slot, which is the next nudge anyway, and an
 *      appointment (`origin: ENCOUNTER`) is one-shot and closes (see
 *      `holdsOpenAfterReminder`). The per-day claim in `notification_events`
 *      stays the guard against a second send on the same local day.
 *   2. Auto-resolve from an incoming measurement. Before deciding to
 *      fire, the runner checks whether a matching reading of the
 *      reminder's `measurementType` has landed since the last satisfy
 *      (BP matched on `BLOOD_PRESSURE_SYS`). If so it advances
 *      `lastSatisfiedAt` + recomputes `nextDueAt` and skips the nudge —
 *      the user who already measured today never gets nagged. This is a
 *      query in the cron, NOT a hook on the hot iOS batch-ingest path.
 *      Free-text reminders (no `measurementType`) never auto-resolve;
 *      they advance only on a manual satisfy.
 *   3. `notificationPrefs.measurementReminder.clientManaged` suppresses the
 *      server-side APNs send only, and it does so in the dispatcher — the
 *      tick dispatches for every user and lets the cascade decide.
 */
import { ownedByActiveAccount } from "@/lib/account-deletion/active-account";
import type { PrismaClient } from "@/generated/prisma/client";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { coerceLocale, type Locale } from "@/lib/i18n/config";
import { resolveJobLocale } from "@/lib/i18n/job-locale";
import { wallClockInTz } from "@/lib/tz/wall-clock";
import { wentUndelivered } from "@/lib/notifications/delivery-outcome";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import {
  claimNotificationEvent,
  releaseNotificationEvent,
  REMINDER_DEDUP_LOOKBACK_MS,
} from "@/lib/notifications/reminder-dedup";
import { getEvent } from "@/lib/logging/context";
import { isModuleEnabled } from "@/lib/modules/gate";
import {
  byHourTimesOfDay,
  computeReminderNextDueAt,
  type ReminderScheduleInput,
} from "@/lib/measurement-reminders/scheduling";
import { findSatisfyingEvent } from "@/lib/measurement-reminders/resolve";
import { satisfyReminder } from "@/lib/measurement-reminders/satisfy";
import {
  reminderModule,
  satisfyDueReminders,
  type SatisfyDueSummary,
} from "@/lib/measurement-reminders/satisfy-due";
import { evaluateCoachContextReminders } from "@/lib/ai/coach/context-reminders";
import { calendarDaysUntil } from "@/lib/measurement-reminders/due-day";
import { holdsOpenAfterReminder } from "@/lib/measurement-reminders/holds-open";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";
import {
  makeFormatters,
  type DateFormatPreference,
  type TimeFormatPreference,
} from "@/lib/format-locale";
import {
  APPOINTMENT_REMINDER_ADDRESS_INCLUDE,
  appointmentReminderAddress,
  appointmentReminderVisitPath,
} from "@/lib/encounters/appointment-reminder";

/**
 * Slack added to `now` when scanning for due reminders, so a `nextDueAt`
 * stamped just ahead of a tick still falls inside the same hour window.
 * One tick interval (15 min) — small enough that the in-Node hour gate stays
 * the authoritative fire decision.
 */
const DUE_QUERY_SLACK_MS = 15 * 60_000;

/** Calendar days an open reminder waits at most before it is sent again. */
export const CHECKUP_REPEAT_DAYS = 7;

/**
 * Calendar days an open reminder waits before it is sent again: its own
 * interval for a rolling reminder, capped at {@link CHECKUP_REPEAT_DAYS}, so
 * a missed every-two-days reading is asked for again every second day rather
 * than once a week; a week for everything else that stays open.
 */
function checkupRepeatDays(reminder: { intervalDays?: number | null }): number {
  const interval = reminder.intervalDays ?? null;
  if (interval === null) return CHECKUP_REPEAT_DAYS;
  return Math.max(1, Math.min(interval, CHECKUP_REPEAT_DAYS));
}

/**
 * v1.39.2 — whether an open check-up's repeat nudge is still being held.
 *
 * Held when the last delivered nudge was for THIS slot (`lastNotifiedAt` at
 * or after `nextDueAt`) and fewer than {@link checkupRepeatDays} calendar
 * days have passed in the person's timezone. Calendar days rather than a
 * N × 24 h gap, because the tick fires within the notify hour and the next
 * tick can land a few seconds earlier on the clock than the first send did.
 *
 * A slot that moved after the last nudge — a snooze to a named day, a
 * Telegram "later", a skip, a satisfy — is a new slot and is never held.
 */
export function isCheckupRepeatHeld(
  reminder: {
    nextDueAt: Date | null;
    lastNotifiedAt?: Date | null;
    intervalDays?: number | null;
  },
  timezone: string,
  now: Date,
): boolean {
  const { nextDueAt, lastNotifiedAt } = reminder;
  if (!nextDueAt || !lastNotifiedAt) return false;
  if (lastNotifiedAt.getTime() < nextDueAt.getTime()) return false;
  return (
    calendarDaysUntil(now, lastNotifiedAt, timezone) <
    checkupRepeatDays(reminder)
  );
}

export interface MeasurementReminderSummary {
  candidatesScanned: number;
  inWindow: number;
  dispatched: number;
  autoResolved: number;
  skippedNotDue: number;
  skippedOutsideWindow: number;
  skippedModuleDisabled: number;
  skippedNoChannel: number;
  /** v1.37.19 — slot already claimed for this local day (racing worker or crash-recovery replay). */
  skippedAlreadyClaimed: number;
  /** v1.39.2 — open check-up already reminded for this slot within the week. */
  skippedRepeatHeld: number;
  /** v1.18.1 — expired COACH course-window reminders soft-deleted this tick. */
  expiredCleaned: number;
  failed: number;
}

/**
 * v1.18.1 — soft-delete COACH course-window reminders whose finite window
 * has elapsed. A Coach-suggested protocol (the ESH/AHA 7-day BP cadence)
 * carries a non-NULL `endsOn`; once the recurrence engine walks past it the
 * row's `nextDueAt` is stamped NULL (no future occurrence). Such a row can
 * never fire again, so it would otherwise linger forever in the Vorsorge
 * list as a dead "completed course". Tombstone it so the surface stays
 * clean. Scoped to `origin: COACH` so a user's open-ended VORSORGE row with
 * a one-shot `endsOn` is never touched without intent.
 */
async function cleanupExpiredCoachReminders(
  prisma: PrismaClient,
  now: Date,
): Promise<number> {
  const result = await prisma.measurementReminder.updateMany({
    where: ownedByActiveAccount({
      deletedAt: null,
      origin: "COACH" as const,
      endsOn: { not: null, lt: now },
      nextDueAt: null,
    }),
    data: { deletedAt: now },
  });
  return result.count;
}

/**
 * The local hours a reminder fires at: every `BYHOUR` of its rule (the
 * twice-daily BP protocol `FREQ=DAILY;BYHOUR=7,19`), else its `notifyHour`.
 */
function reminderFireHours(reminder: {
  notifyHour: number;
  rrule?: string | null;
}): number[] {
  const byHour = byHourTimesOfDay(reminder.rrule ?? null);
  return byHour
    ? byHour.map((hhmm) => Number(hhmm.slice(0, 2)))
    : [reminder.notifyHour];
}

/**
 * The local hour the reminder's current slot belongs to: the hour of
 * `nextDueAt` on the user's clock when that is one of its fire hours, else
 * `notifyHour` (a slot stamped before the hour was edited, or a test
 * fixture with no real slot). For a single-hour reminder this is always
 * `notifyHour`; for `BYHOUR=7,19` the evening slot reads 19, so it is sent
 * in the evening instead of waiting for the next morning.
 */
export function reminderSlotHour(
  reminder: {
    nextDueAt: Date | null;
    notifyHour: number;
    rrule?: string | null;
  },
  timezone: string,
): number {
  const hours = reminderFireHours(reminder);
  if (reminder.nextDueAt !== null && hours.length > 1) {
    const slotHour = wallClockInTz(reminder.nextDueAt, timezone).hour;
    if (hours.includes(slotHour)) return slotHour;
  }
  return reminder.notifyHour;
}

/** Whether `now` lies in the hour from `from` on. */
function inHourFrom(from: Date | null, now: Date): boolean {
  const passed = from === null ? -1 : now.getTime() - from.getTime();
  return passed >= 0 && passed < 60 * 60_000;
}

/**
 * The instant a reminder was put off to, while that is its current slot. A
 * Telegram "Later" names a time and not a day, so the reminder comes back in
 * the hour after it, whatever its own hour is.
 */
function putOffTo(reminder: {
  nextDueAt: Date | null;
  snoozedUntil?: Date | null;
}): Date | null {
  const { nextDueAt, snoozedUntil } = reminder;
  return snoozedUntil && snoozedUntil.getTime() === nextDueAt?.getTime()
    ? snoozedUntil
    : null;
}

/**
 * Pure due-predicate: at this instant, is the reminder due AND inside the
 * local hour of its current slot?
 *
 * "Due" = `nextDueAt != null` and `now >= nextDueAt`. The hour gate keeps
 * a reminder that became overdue overnight from firing at 03:00 — it
 * waits for its slot's hour (`reminderSlotHour`: the `notifyHour`, or the
 * matching `BYHOUR` of a multi-hour rule) to come round in the user's
 * timezone. Pulled out so the unit tests can pin the window boundary
 * (08:59 → no, 09:00 → yes, 09:59 → yes, 10:00 → no) without the DB.
 */
export function evaluateMeasurementReminderDue(
  reminder: {
    enabled: boolean;
    nextDueAt: Date | null;
    notifyHour: number;
    rrule?: string | null;
    snoozedUntil?: Date | null;
  },
  timezone: string,
  now: Date,
): { fire: boolean; inHourWindow: boolean; isDue: boolean } {
  if (!reminder.enabled || reminder.nextDueAt === null) {
    return { fire: false, inHourWindow: false, isDue: false };
  }
  const tz = timezone || DEFAULT_TIMEZONE;
  const isDue = now.getTime() >= reminder.nextDueAt.getTime();
  const parts = wallClockInTz(now, tz);
  const inHourWindow =
    parts.hour === reminderSlotHour(reminder, tz) ||
    inHourFrom(putOffTo(reminder), now);
  return { fire: isDue && inHourWindow, inHourWindow, isDue };
}

/**
 * Build the localised title + body for the Vorsorge push.
 */
export function buildMeasurementReminderPayload(
  locale: string | null | undefined,
  label: string,
  location: string | null,
  /** An appointment's day and time in the reader's words; none on a checkup. */
  appointmentAt?: (locale: Locale) => string,
): { title: string; body: string } {
  const reader = coerceLocale(locale);
  const t = getServerTranslator(reader).t;
  const base = appointmentAt
    ? `${label}, ${appointmentAt(reader)}`
    : t("measurementReminders.pushBody", { label });
  const body = location
    ? `${base} ${t("measurementReminders.pushLocation", { location })}`
    : base;
  return {
    title: t(
      appointmentAt
        ? "measurementReminders.appointmentPushTitle"
        : "measurementReminders.pushTitle",
    ),
    body,
  };
}

/** The day and time of a visit, as its owner's settings spell them. */
function appointmentTime(
  reminder: { origin: string; anchorDate: Date | null },
  timezone: string,
  person: {
    timeFormat: TimeFormatPreference;
    dateFormat: DateFormatPreference;
  },
): ((locale: Locale) => string) | undefined {
  const { origin, anchorDate } = reminder;
  if (origin !== "ENCOUNTER" || anchorDate === null) return undefined;
  return (locale) => {
    const f = makeFormatters(
      locale,
      timezone,
      person.timeFormat,
      person.dateFormat,
    );
    return `${f.dateWithWeekday(anchorDate)}, ${f.time(anchorDate)}`;
  };
}

/**
 * What a send is claimed under. A checkup goes out once a local day, a
 * multi-hour rule once for each slot hour, an appointment once for each time
 * it is booked for: moved after its nudge, it gets one for the new time. One
 * put off goes out once more, on the day of the first one too.
 */
function sendClaimKey(
  reminder: {
    id: string;
    origin: string;
    anchorDate: Date | null;
    nextDueAt: Date | null;
    notifyHour: number;
    rrule: string | null;
    snoozedUntil: Date | null;
  },
  timezone: string,
  now: Date,
): string {
  if (reminder.origin === "ENCOUNTER" && reminder.anchorDate !== null) {
    return `measurement:${reminder.id}:${reminder.anchorDate.toISOString()}`;
  }
  const until = putOffTo(reminder);
  const slotSuffix = until
    ? `:later-${until.getTime()}`
    : reminderFireHours(reminder).length > 1
      ? `T${String(reminderSlotHour(reminder, timezone)).padStart(2, "0")}`
      : "";
  return `measurement:${reminder.id}:${userDayKey(now, timezone)}${slotSuffix}`;
}

/**
 * Run one Vorsorge-reminder cron tick. Iterates every live, enabled
 * reminder, auto-resolves the typed ones against incoming readings,
 * and dispatches a `MEASUREMENT_REMINDER` push for any that are due
 * inside the user's local notify-hour window.
 */
export async function runMeasurementReminderTick(
  prisma: PrismaClient,
  now: Date,
  options: {
    dispatch?: typeof dispatchNotification;
    /**
     * v1.18.0 module gate — injectable so the unit tests pin the
     * disabled-module skip without the gate's DB reads. Defaults to the
     * real `isModuleEnabled` resolver.
     */
    isModuleEnabled?: typeof isModuleEnabled;
  } = {},
): Promise<MeasurementReminderSummary> {
  const dispatchImpl = options.dispatch ?? dispatchNotification;
  const moduleGate = options.isModuleEnabled ?? isModuleEnabled;

  const summary: MeasurementReminderSummary = {
    candidatesScanned: 0,
    inWindow: 0,
    dispatched: 0,
    autoResolved: 0,
    skippedNotDue: 0,
    skippedOutsideWindow: 0,
    skippedModuleDisabled: 0,
    skippedNoChannel: 0,
    skippedAlreadyClaimed: 0,
    skippedRepeatHeld: 0,
    expiredCleaned: 0,
    failed: 0,
  };

  // v1.18.1 — sweep expired COACH course-window reminders before scanning
  // the due set, so a self-expired protocol drops out of the list and the
  // dispatch loop never re-evaluates a row that can never fire again.
  summary.expiredCleaned = await cleanupExpiredCoachReminders(prisma, now);

  // Bound the scan to reminders that could plausibly fire this tick so Postgres
  // uses `measurement_reminders_user_id_next_due_at_idx` instead of loading the
  // whole cross-tenant enabled set 4×/hour. `nextDueAt` is stamped at the
  // notify-hour boundary, so anything due is already <= now; the small slack
  // (one tick interval) covers a stamp landing just ahead of a :00 tick. A
  // null `nextDueAt` is a non-recurring reminder that can never fire — the
  // in-Node `evaluateMeasurementReminderDue` short-circuits it anyway, so
  // excluding it here is parity. Reminders satisfied early re-anchor once they
  // cross due, before any nudge fires, so dropping future rows is safe.
  const dueFloor = new Date(now.getTime() + DUE_QUERY_SLACK_MS);
  const reminders = await prisma.measurementReminder.findMany({
    where: ownedByActiveAccount({
      deletedAt: null,
      enabled: true,
      nextDueAt: { not: null, lte: dueFloor },
    }),
    include: {
      user: {
        select: {
          id: true,
          timezone: true,
          locale: true,
          timeFormat: true,
          dateFormat: true,
        },
      },
      ...APPOINTMENT_REMINDER_ADDRESS_INCLUDE,
    },
  });

  for (const reminder of reminders) {
    summary.candidatesScanned += 1;
    try {
      const timezone = reminder.user.timezone || DEFAULT_TIMEZONE;
      const appointment = reminder.origin === "ENCOUNTER";
      // The visit has begun: a nudge would come too late.
      if (appointment && reminder.anchorDate && now >= reminder.anchorDate) {
        await rollOn(prisma, reminder, { nextDueAt: null });
        summary.skippedOutsideWindow += 1;
        continue;
      }

      // v1.39.2 — a reminder already sent for its current slot stays in
      // this scan every tick until it is satisfied. Outside its notify hour
      // there is nothing it could do this tick, so skip it before the
      // auto-resolve read: the eventful `reminder-satisfy` worker resolves it
      // the moment a reading or lab result lands, and the safety-net poll
      // below still runs for it once a day, in the notify hour. The repeat
      // hold stays after that poll on purpose, so the safety net is daily
      // rather than once per repeat.
      if (
        reminder.lastNotifiedAt != null &&
        reminder.nextDueAt !== null &&
        reminder.lastNotifiedAt.getTime() >= reminder.nextDueAt.getTime() &&
        wallClockInTz(now, timezone).hour !==
          reminderSlotHour(reminder, timezone)
      ) {
        summary.skippedOutsideWindow += 1;
        continue;
      }

      // ── Auto-resolve from an incoming event ────────────────────────
      // Cheap safety-net poll, in the cron (the eventful `reminder-satisfy`
      // worker is the fast path). A typed reminder resolves from a matching
      // Measurement; a free-text reminder resolves from a LabResult (the
      // Lab↔Vorsorge link). Both go through the shared `findSatisfyingEvent`
      // + `satisfyReminder` primitives so the cron and the worker can never
      // diverge. A reading inside the current due cycle means the user
      // already measured — re-anchor + skip the nudge.
      const satisfiedAt = await findSatisfyingEvent(
        prisma,
        reminder.user.id,
        reminder,
      );
      if (satisfiedAt) {
        const result = await satisfyReminder(
          prisma,
          reminder,
          timezone,
          satisfiedAt,
          // Which arm of `findSatisfyingEvent` matched: a typed reminder
          // resolves from a Measurement, a free-text one from a LabResult.
          reminder.measurementType !== null ? "auto_measurement" : "auto_lab",
        );
        if (result.satisfied) {
          summary.autoResolved += 1;
          continue;
        }
      }

      const decision = evaluateMeasurementReminderDue(reminder, timezone, now);

      if (!decision.isDue) {
        summary.skippedNotDue += 1;
        continue;
      }
      // An appointment is due at its own lead, whatever hour that is.
      if (!decision.inHourWindow && !appointment) {
        summary.skippedOutsideWindow += 1;
        continue;
      }

      // v1.39.2 — an open check-up stays due after its nudge, so without
      // this it would qualify again at every notify hour. Its interval, at
      // most a week, is the repeat; the per-day claim is not enough alone.
      if (!appointment && isCheckupRepeatHeld(reminder, timezone, now)) {
        summary.skippedRepeatHeld += 1;
        continue;
      }

      summary.inWindow += 1;

      // v1.18.0 module gate — a reminder whose measurement type belongs to
      // a toggleable module (`reminderModule`) must not fire once the user
      // turns that module off. Core-vital reminders (weight / BP / pulse /
      // body comp) and free-text reminders map to no module and are never
      // gated. Checked after the due + window gates so the gate read only
      // fires for reminders that would otherwise dispatch this tick.
      const gatedModule = reminderModule(reminder.measurementType);
      if (
        gatedModule !== null &&
        !(await moduleGate(reminder.user.id, gatedModule))
      ) {
        getEvent()?.addMeta(
          "measurement_reminder.skipped_module_disabled",
          `${reminder.id}:${gatedModule}`,
        );
        summary.skippedModuleDisabled += 1;
        // Advance past this cycle so a disabled-module reminder does not pin
        // the server tick re-evaluating the same overdue slot every 15
        // minutes for the rest of the day. The user turned the module off,
        // so there is nothing this reminder could still deliver.
        await advanceNextDue(prisma, reminder, timezone, now);
        continue;
      }

      // `measurementReminder.clientManaged` is NOT consulted here. It
      // suppresses the server's APNs send only — the dispatcher's APNs
      // branch owns that decision and emits the
      // `measurement_reminder.suppressed_client_managed` annotation per
      // skip. The tick used to suppress every channel AND advance
      // `nextDueAt`, so a preventive-care reminder that never reached the
      // user was filed as handled and vanished from the card and the digest.
      // Now, when nothing delivers, the no-channel branch below leaves the
      // reminder overdue and visible.
      // v1.37.19 — claim the slot BEFORE provider egress, the
      // documented claim-first pattern from `reminder-dedup.ts`. The old
      // order (dispatch, then advance `nextDueAt`) double-sent when the
      // worker crashed between the two; the claim is the durable record
      // that this reminder's due cycle went out today. The trade is the
      // same one the medication tick accepts: a crash mid-dispatch burns
      // the slot for this local day rather than risking a repeat, and the
      // next local day starts clean.
      const claim = {
        recordUserId: reminder.user.id,
        eventType: "MEASUREMENT_REMINDER",
        dedupKey: sendClaimKey(reminder, timezone, now),
      };
      const claimed = await claimNotificationEvent(prisma, {
        ...claim,
        since: new Date(now.getTime() - REMINDER_DEDUP_LOOKBACK_MS),
      });
      if (!claimed) {
        summary.skippedAlreadyClaimed += 1;
        continue;
      }

      // An appointment's address lives encrypted on its practitioner and is
      // resolved here; a checkup's is its own free-text column.
      const address = appointmentReminderAddress(reminder);
      const visitUrl = appointmentReminderVisitPath(reminder);
      const appointmentAt = appointmentTime(reminder, timezone, reminder.user);
      const renderForRecipient = (locale: Locale) => {
        const { title, body } = buildMeasurementReminderPayload(
          locale,
          reminder.label,
          address,
          appointmentAt,
        );
        return { title, message: body };
      };

      // An appointment nudge is dispatched without its Done / Later
      // affordance. It rides the same event type as a checkup — one engine,
      // one cron, deliberately — but every by-id reminder surface refuses an
      // ENCOUNTER-origin row: satisfying one would mark an appointment
      // attended from a notification, and postponing one would move a date the
      // visit record still believes it owns. The channels each drop their own
      // affordance from this flag rather than re-deriving the origin.
      const outcome = await dispatchImpl({
        eventType: "MEASUREMENT_REMINDER",
        userId: reminder.user.id,
        ...renderForRecipient(await resolveJobLocale(reminder.user.locale)),
        renderForRecipient,
        ...(appointment ? { suppressActions: true } : {}),
        metadata: {
          scheduledAt: now.toISOString(),
          reminderId: reminder.id,
          // An appointment opens its visit; a checkup keeps the event's
          // default, the checkups list.
          ...(visitUrl ? { url: visitUrl } : {}),
        },
      });

      // No channel succeeded: `nextDueAt` stays, so the reminder stays
      // visible as overdue. A failed delivery gives its claim back and is
      // tried again within the hour, and no longer: a channel that keeps
      // failing is switched off after five attempts, for every reminder.
      if (!outcome.dispatched) {
        const again = !appointment || inHourFrom(reminder.nextDueAt, now);
        if (again && wentUndelivered(outcome)) {
          await releaseNotificationEvent(prisma, claim);
        }
        summary.skippedNoChannel += 1;
        continue;
      }

      // Dispatch succeeded. Record the delivery; a reminder that stays due
      // keeps its due date (it is still open, and `lastNotifiedAt` holds the
      // repeat), a short calendar rule rolls on past this slot.
      await recordDelivery(prisma, reminder, timezone, now);
      summary.dispatched += 1;
    } catch (err: unknown) {
      summary.failed += 1;
      const message = err instanceof Error ? err.message : String(err);
      getEvent()?.addWarning(
        `measurement-reminder per-reminder dispatch failed for ${reminder.id}: ${message}`,
      );
    }
  }

  return summary;
}

export interface ReminderSatisfySummary extends SatisfyDueSummary {
  /** Coach context-cue reminders the same ingest event surfaced. */
  coachContextSurfaced: number;
}

/**
 * v1.18.1 — eventful satisfaction for one user. Called by the
 * `reminder-satisfy` worker right after a measurement / lab write lands
 * (from any ingest path: manual create, batch, or a device sync). The
 * 15-min cron remains the idempotent safety-net behind this.
 *
 * Loads the user's live, enabled reminders that could auto-resolve (typed
 * → a Measurement; free-text → a LabResult), and for each runs the SAME
 * `findSatisfyingEvent` + `satisfyReminder` primitives the cron uses, so
 * "I just weighed myself, stop reminding me" resolves immediately instead
 * of waiting up to 15 minutes.
 *
 * Respects the module toggle: a reminder whose measurement type belongs to
 * a disabled module produces no engine activity (the same gate the cron
 * dispatch applies). Forward-only `satisfyReminder` makes a duplicate
 * enqueue + the trailing cron poll converge without double-stamping.
 */
export async function runReminderSatisfyForUser(
  prisma: PrismaClient,
  userId: string,
  now: Date,
  options: { isModuleEnabled?: typeof isModuleEnabled } = {},
): Promise<ReminderSatisfySummary> {
  const summary: ReminderSatisfySummary = {
    ...(await satisfyDueReminders(prisma, userId, options.isModuleEnabled)),
    coachContextSurfaced: 0,
  };

  // Coach context-cue reminders ("next time you log X") ride the same
  // eventful hook: the measurement that satisfies a Vorsorge cadence is
  // the same evidence a NEXT_*_LOGGED cue waits for. Fault-isolated — a
  // context failure never costs the Vorsorge resolution above.
  try {
    const outcome = await evaluateCoachContextReminders(
      prisma,
      userId,
      "measurement",
      now,
    );
    summary.coachContextSurfaced = outcome.surfaced;
    summary.failed += outcome.errored;
  } catch (err: unknown) {
    summary.failed += 1;
    const message = err instanceof Error ? err.message : String(err);
    getEvent()?.addWarning(
      `reminder-satisfy coach context evaluation failed for ${userId}: ${message}`,
    );
  }

  return summary;
}

type RollableReminder = {
  id: string;
  nextDueAt: Date | null;
  intervalDays: number | null;
  rrule: string | null;
  anchorDate: Date | null;
  notifyHour: number;
  lastSatisfiedAt: Date | null;
  createdAt: Date;
  endsOn: Date | null;
};

/**
 * The slot a reminder rolls on to after it fired at `now`: the next
 * occurrence strictly after `now`, or `null` when there is none (a one-shot,
 * or a course window that has ended). Does NOT touch `lastSatisfiedAt` — a
 * fired reminder is not "satisfied", it just rolls to its next slot.
 */
function nextSlotAfterReminder(
  reminder: RollableReminder,
  timezone: string,
  now: Date,
): Date | null {
  // The slot must move strictly forward. For an `rrule` the engine already
  // walks to the next strictly-after-now occurrence, so passing the row
  // as-is is correct. For a ROLLING reminder the engine anchors the
  // first-due slot AT `anchorDate ?? createdAt` when never satisfied, which
  // stays ≤ now and would re-fire every tick — so re-anchor the rolling
  // cadence on `now` to roll it forward by exactly one interval. A delivered
  // rolling reminder never comes here (it stays due); the rolling arm serves
  // the disabled-module skip, where nothing is left to deliver.
  const rolling = reminder.intervalDays !== null;
  const scheduleInput: ReminderScheduleInput = {
    intervalDays: reminder.intervalDays,
    rrule: reminder.rrule,
    anchorDate: reminder.anchorDate,
    notifyHour: reminder.notifyHour,
    lastSatisfiedAt: rolling ? now : reminder.lastSatisfiedAt,
    createdAt: reminder.createdAt,
    endsOn: reminder.endsOn,
  };
  return computeReminderNextDueAt(scheduleInput, timezone, now);
}

/** Stamp the send, and roll a reminder on that does not stay open after it. */
async function recordDelivery(
  prisma: PrismaClient,
  reminder: Parameters<typeof holdsOpenAfterReminder>[0] & RollableReminder,
  timezone: string,
  now: Date,
): Promise<void> {
  if (holdsOpenAfterReminder(reminder, timezone, now)) {
    await prisma.measurementReminder.update({
      where: { id: reminder.id },
      data: { lastNotifiedAt: now },
    });
    return;
  }
  await rollOn(prisma, reminder, {
    nextDueAt: nextSlotAfterReminder(reminder, timezone, now),
    lastNotifiedAt: now,
  });
}

/**
 * Advance `nextDueAt` past the current slot. Used after a disabled-module
 * skip, where nothing the reminder could deliver is left for this cycle.
 */
async function advanceNextDue(
  prisma: PrismaClient,
  reminder: RollableReminder,
  timezone: string,
  now: Date,
): Promise<void> {
  await rollOn(prisma, reminder, {
    nextDueAt: nextSlotAfterReminder(reminder, timezone, now),
  });
}

/**
 * Write the next slot, unless the slot moved since this tick read it. A tick
 * reads every due reminder once and then sends them one by one; a snooze, an
 * edit or a removal made meanwhile is the person's, and wins.
 */
async function rollOn(
  prisma: PrismaClient,
  reminder: RollableReminder,
  data: { nextDueAt: Date | null; lastNotifiedAt?: Date },
): Promise<void> {
  await prisma.measurementReminder.updateMany({
    where: {
      id: reminder.id,
      nextDueAt: reminder.nextDueAt,
      deletedAt: null,
    },
    data,
  });
}
